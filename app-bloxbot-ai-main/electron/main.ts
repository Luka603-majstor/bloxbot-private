import { randomUUID } from "node:crypto";
import { rename, readFile, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell } from "electron";
import { autoUpdater } from "electron-updater";
import { Cause, Data, Effect, Layer, ManagedRuntime, Schema } from "effect";

import {
  type AppConfig,
  AppConfigPatchSchema,
  AppConfigSchema,
  DEFAULT_APP_CONFIG,
  LiveBlenderMcpStatusSchema,
  type OpenCodeStartupProgress,
  SystemNotificationSchema,
} from "../src/types/desktop";
import {
  ExplorerDetailsRequestSchema,
  ExplorerEditSchema,
  ExplorerNodeDetailsSchema,
  ExplorerSyncRequestSchema,
  type ExplorerEdit,
  type ExplorerEditUndoSnapshot,
} from "../src/lib/explorer";
import {
  StudioTargetDiscoverySchema,
  StudioTargetSelectionSchema,
} from "../src/types/studioTarget";
import { handleLastWindowClosed } from "./appLifecycle";
import { createMainErrorReporter } from "./errorReporter";
import { syncExplorerTree } from "./explorerTree";
import { findInstructionFiles, readInstructions, saveInstructions } from "./instructionFiles";
import {
  type CallStudioTool,
  discoverStudioTargets,
  inspectExplorerNode,
  selectStudioTarget,
} from "./studioQueries";
import { withSystemPrompt } from "./opencodeConfig";
import { channels } from "./channels";
import { makeOpenCodeLayer, OpenCode } from "./services/OpenCode";
import { createSystemNotifier, notificationSettingsUrl } from "./systemNotifications";
import { makeStudioMcpBrokerLayer, StudioMcpBroker } from "./services/StudioMcpBroker";
import { BlenderMcpBridge } from "./services/BlenderMcpBridge";
import { collectAdaptiveSystemReport } from "./adaptiveSystem";
import { AssetManagerService } from "./services/AssetManager";
import { managedGlbPreviewError } from "./services/assetPreviewValidation";
import { runRobloxRuntimeTest } from "./studioIntegrationTest";
import { createVisualEngineReportCollector } from "./visualEngine";
import { LuauKnowledgeService } from "./services/luauKnowledge";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
const defaultConfig: AppConfig = DEFAULT_APP_CONFIG;
const configMutex = Effect.unsafeMakeSemaphore(1);
const MAX_EXPLORER_ROLLBACKS = 50;

function configPath(): string {
  return join(app.getPath("userData"), "bloxbot-store.json");
}

let mainWindow: BrowserWindow | null = null;
let quitting = false;

const showSystemNotification = createSystemNotifier({
  isSupported: () => Notification.isSupported(),
  // BloxBot plays its own sound, if the user wants one.
  create: (content) => new Notification({ ...content, silent: true }),
  onClick: (id) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send(channels.systemNotificationClicked, id);
  },
});

function currentUsername(): string | undefined {
  try {
    return userInfo().username;
  } catch {
    return undefined;
  }
}

const mainErrorReporter = createMainErrorReporter({
  channel: channels.mainError,
  home: app.getPath("home"),
  username: currentUsername(),
});

/** Sends a main-process error to the renderer, which reports it if analytics is on. */
function reportMainError(source: string, error: unknown): void {
  mainErrorReporter.report(source, error);
}

// A monitor observes without replacing Electron's own uncaught-exception handling.
process.on("uncaughtExceptionMonitor", (error) => reportMainError("main_uncaught_exception", error));
// Electron only warns about unhandled rejections; keep that log line and report it.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection in the main process:", reason);
  reportMainError("main_unhandled_rejection", reason);
});

const reportLayerFailure = (source: string) => (cause: Cause.Cause<unknown>) =>
  Effect.sync(() => {
    if (!Cause.isInterruptedOnly(cause)) reportMainError(source, Cause.squash(cause));
  });

class DesktopMainError extends Data.TaggedError("DesktopMainError")<{
  message: string;
  cause?: unknown;
}> {}

const assetManager = new AssetManagerService({
  projectRoot: join(currentDirectory, "..", ".."),
  resourcesPath: process.resourcesPath,
  isPackaged: app.isPackaged,
  userDataDirectory: app.getPath("userData"),
});
const luauKnowledge = new LuauKnowledgeService({
  cacheFilePath: join(app.getPath("userData"), "luau-upstream-knowledge.md"),
});
const liveBlenderMcp = new BlenderMcpBridge();
const studioMcpBrokerLayer = makeStudioMcpBrokerLayer({
  workspace: join(app.getPath("home"), "BloxBot"),
  workflowFilePath: join(app.getPath("userData"), "studio-production-workflows.json"),
  localAppData: process.env.LOCALAPPDATA,
  comSpec: process.env.ComSpec,
  systemRoot: process.env.SystemRoot,
  localBlenderAssetTasks: {
    submit: async (request) => {
      const status = await assetManager.start();
      if (status.state !== "running") {
        throw new Error(`Local Asset Manager did not start: ${status.message}`);
      }
      const { name, ...parameters } = request;
      return assetManager.createTask({ kind: "blender.asset", name, parameters });
    },
    get: async (taskId) => {
      const status = await assetManager.start();
      if (status.state !== "running") {
        throw new Error(`Local Asset Manager did not start: ${status.message}`);
      }
      const task = await assetManager.getTask(taskId);
      if (task.kind !== "blender.asset") {
        throw new Error("The requested task is not a Blender asset task.");
      }
      return task;
    },
  },
  liveBlenderMcp,
  // Reported once per launch, after the startup retries, and not when Studio isn't installed.
  onStartFailure: (error) => reportMainError("studio_mcp_broker_start", error),
}).pipe(Layer.tapErrorCause(reportLayerFailure("studio_mcp_broker_start")));

const openCodeBinaryDirectory = join(app.getPath("userData"), "opencode");
let visualEngineReportCollector: ReturnType<typeof createVisualEngineReportCollector> | null = null;

const openCodeRuntime = ManagedRuntime.make(
  makeOpenCodeLayer({
      binaryCacheDirectory: openCodeBinaryDirectory,
      workspace: join(app.getPath("home"), "BloxBot"),
      loadSystemPrompt: () =>
        Effect.gen(function* () {
          const systemPrompt = yield* loadConfig.pipe(
            Effect.map((config) => config.systemPrompt),
            Effect.catchAll(() => Effect.succeed(null)),
          );
          const knowledge = yield* Effect.tryPromise({
            try: () => luauKnowledge.getKnowledge(),
            catch: (cause) =>
              new DesktopMainError({ message: "Failed to load official Luau knowledge", cause }),
          }).pipe(
            Effect.catchAll((error) => {
              reportMainError("luau_knowledge_load", error);
              return Effect.succeed(null);
            }),
          );
          return [systemPrompt, knowledge].filter(Boolean).join("\n\n");
        }),
      onStartupProgress: (progress: OpenCodeStartupProgress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(channels.openCodeStartupProgress, progress);
        }
      },
    }).pipe(
    Layer.tapErrorCause(reportLayerFailure("opencode_start")),
    Layer.provideMerge(studioMcpBrokerLayer),
  ),
);

function isMissingFile(cause: unknown): boolean {
  return (
    cause !== null &&
    typeof cause === "object" &&
    "code" in cause &&
    cause.code === "ENOENT"
  );
}

function parseExternalUrl(rawUrl: string) {
  return Effect.try({
    try: () => new URL(rawUrl),
    catch: (cause) =>
      new DesktopMainError({ message: "Only HTTP and HTTPS links can be opened", cause }),
  }).pipe(
    Effect.flatMap((url) =>
      url.protocol === "https:" || url.protocol === "http:"
        ? Effect.succeed(url)
        : Effect.fail(
            new DesktopMainError({ message: "Only HTTP and HTTPS links can be opened" }),
          ),
    ),
  );
}

const loadConfig = Effect.gen(function* () {
  const contents = yield* Effect.tryPromise({
    try: () => readFile(configPath(), "utf8"),
    catch: (cause) => new DesktopMainError({ message: "Failed to read app configuration", cause }),
  }).pipe(
    Effect.catchAll((error) =>
      isMissingFile(error.cause) ? Effect.succeed(null) : Effect.fail(error),
    ),
  );
  if (contents === null) return defaultConfig;

  return yield* Effect.gen(function* () {
    const stored = yield* Effect.try({
      try: () => JSON.parse(contents) as unknown,
      catch: (cause) => new DesktopMainError({ message: "App configuration is invalid", cause }),
    });
    const candidate =
      stored !== null && typeof stored === "object" ? { ...defaultConfig, ...stored } : defaultConfig;
    return yield* Schema.decodeUnknown(AppConfigSchema)(candidate).pipe(
      Effect.mapError(
        (cause) => new DesktopMainError({ message: "App configuration is invalid", cause }),
      ),
    );
  }).pipe(
    Effect.tapError((error) => Effect.logWarning(error.message, error.cause)),
    Effect.catchAll(() => Effect.succeed(defaultConfig)),
  );
});

function patchConfig(input: unknown) {
  return Effect.gen(function* () {
    const patch = yield* Schema.decodeUnknown(AppConfigPatchSchema)(input).pipe(
      Effect.mapError(
        (cause) => new DesktopMainError({ message: "App configuration patch is invalid", cause }),
      ),
    );
    const current = yield* loadConfig;
    const next = { ...current, ...patch };
    yield* Effect.tryPromise({
      try: async () => {
        const destination = configPath();
        const temporary = `${destination}.${process.pid}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
          await rename(temporary, destination);
        } catch (cause) {
          await rm(temporary, { force: true }).catch(() => undefined);
          throw cause;
        }
      },
      catch: (cause) =>
        new DesktopMainError({ message: "Failed to write app configuration", cause }),
    });
  }).pipe(configMutex.withPermits(1));
}

const runMain = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const StudioKeySchema = Schema.String.pipe(Schema.minLength(1), Schema.maxLength(512));
// Instances can nest deeply under long names, so a path gets far more room than an ID.

/** Runs a read against Studio through the broker, keeping Studio's error text for the renderer. */
// OpenCode runs with XDG_CONFIG_HOME inside the workspace (see services/OpenCode.ts).
const openCodeConfigDirectory = () =>
  join(app.getPath("home"), "BloxBot", ".opencode", "config", "opencode");

const queryStudio = <A>(query: (callTool: CallStudioTool) => Promise<A>) =>
  openCodeRuntime.runPromise(
    Effect.gen(function* () {
      const broker = yield* StudioMcpBroker;
      return yield* Effect.tryPromise({
        try: () => query((name, args, options) => Effect.runPromise(broker.callTool(name, args, options))),
        catch: (cause) =>
          new DesktopMainError({
            message: cause instanceof Error ? cause.message : "Studio didn't answer",
            cause,
          }),
      });
    }),
  );

const registerIpcHandlers = Effect.sync(() => {
  const explorerRollbacks = new Map<
    string,
    {
      studioId: string;
      edit: ExplorerEdit;
      snapshot: ExplorerEditUndoSnapshot;
    }
  >();
  ipcMain.on(channels.mainErrorReady, (event) => mainErrorReporter.attach(event.sender));
  ipcMain.handle(channels.getAdaptiveSystemReport, () =>
    runMain(
      Effect.tryPromise({
        try: collectAdaptiveSystemReport,
        catch: (cause) =>
          new DesktopMainError({ message: "Failed to inspect this computer", cause }),
      }),
    ),
  );
  ipcMain.handle(channels.getAssetManagerStatus, () => assetManager.status());
  ipcMain.handle(channels.startAssetManager, () => assetManager.start());
  ipcMain.handle(channels.stopAssetManager, () => assetManager.stop());
  ipcMain.handle(channels.getAssetManagerSystem, () => assetManager.getSystem());
  ipcMain.handle(channels.listAssetTasks, () => assetManager.listTasks());
  ipcMain.handle(channels.listRecoverableAssetTasks, () => assetManager.listRecoverableTasks());
  ipcMain.handle(channels.resumeAssetTask, (_event, taskId: unknown) =>
    assetManager.resumeTask(
      typeof taskId === "string" ? taskId : "",
    ),
  );
  ipcMain.handle(channels.listWorldAreas, () => assetManager.listWorldAreas());
  ipcMain.handle(channels.getWorldArea, (_event, areaKey: unknown) =>
    Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), Schema.maxLength(64)),
    )(areaKey).then((key) => assetManager.getWorldArea(key)),
  );
  ipcMain.handle(channels.getAssetHistory, (_event, assetId: unknown) =>
    Schema.decodeUnknownPromise(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)))(assetId).then(
      (id) => assetManager.getAssetHistory(id),
    ),
  );
  ipcMain.handle(channels.getManagedAssetPreview, async (_event, assetId: unknown) => {
    const id = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)),
    )(assetId);
    const content = await assetManager.readAssetContent(id);
    const bytes = Buffer.from(content.contents);
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (
      !content.fileName.toLowerCase().endsWith(".png") ||
      bytes.length > 4 * 1024 * 1024 ||
      !bytes.subarray(0, signature.length).equals(signature)
    ) {
      throw new DesktopMainError({ message: "The requested asset is not a valid preview PNG." });
    }
    return `data:image/png;base64,${bytes.toString("base64")}`;
  });
  ipcMain.handle(channels.getManagedAssetModel, async (_event, assetId: unknown) => {
    const id = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)),
    )(assetId);
    const content = await assetManager.readAssetContent(id);
    const bytes = Buffer.from(content.contents);
    const previewError = managedGlbPreviewError(content.fileName, bytes);
    if (previewError) throw new DesktopMainError({ message: previewError });
    return new Uint8Array(bytes);
  });
  ipcMain.handle(channels.getLiveBlenderMcpStatus, () =>
    Schema.decodeUnknownPromise(LiveBlenderMcpStatusSchema)(liveBlenderMcp.status()),
  );
  ipcMain.handle(channels.connectLiveBlenderMcp, () =>
    liveBlenderMcp.connect().then((status) =>
      Schema.decodeUnknownPromise(LiveBlenderMcpStatusSchema)(status),
    ),
  );
  ipcMain.handle(channels.disconnectLiveBlenderMcp, () =>
    liveBlenderMcp.disconnect().then((status) =>
      Schema.decodeUnknownPromise(LiveBlenderMcpStatusSchema)(status),
    ),
  );
  ipcMain.handle(channels.importManagedAsset, async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new DesktopMainError({ message: "The BloxBot window is not available for asset import." });
    }
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: "Import an asset into BloxBot",
      properties: ["openFile"],
      filters: [
        {
          name: "Supported assets",
          extensions: ["obj", "glb", "png", "jpg", "jpeg", "wav", "lua", "txt", "zip", "ptex"],
        },
      ],
    });
    if (selection.canceled || !selection.filePaths[0]) return null;
    return assetManager.importAsset(selection.filePaths[0]);
  });
  ipcMain.handle(channels.exportManagedAsset, async (_event, assetId: unknown) => {
    const id = await Schema.decodeUnknownPromise(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)))(
      assetId,
    );
    const content = await assetManager.readAssetContent(id);
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new DesktopMainError({ message: "The BloxBot window is not available for asset export." });
    }
    const selection = await dialog.showSaveDialog(mainWindow, {
      title: "Export BloxBot asset",
      defaultPath: content.fileName,
    });
    if (selection.canceled || !selection.filePath) return false;
    await writeFile(selection.filePath, content.contents);
    return true;
  });
  ipcMain.handle(channels.createAssetTask, (_event, input: unknown) =>
    Schema.decodeUnknownPromise(
      Schema.Struct({
        kind: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(32)),
        name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(64)),
        parameters: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
        priority: Schema.optional(Schema.Number.pipe(Schema.int(), Schema.between(-10, 10))),
        depends_on: Schema.optional(
          Schema.Array(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/))).pipe(Schema.maxItems(16)),
        ),
      }),
    )(input).then((request) => assetManager.createTask(request)),
  );
  ipcMain.handle(channels.createAgentTask, (_event, agentId: unknown, input: unknown) =>
    Promise.all([
      Schema.decodeUnknownPromise(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(32)))(
        agentId,
      ),
      Schema.decodeUnknownPromise(
        Schema.Struct({
          name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(64)),
          input: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
          depends_on: Schema.optional(
            Schema.Array(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/))).pipe(Schema.maxItems(16)),
          ),
        }),
      )(input),
    ]).then(([id, request]) => assetManager.createAgentTask(id, request)),
  );
  ipcMain.handle(channels.cancelAssetTask, (_event, taskId: unknown) =>
    Schema.decodeUnknownPromise(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)))(taskId).then(
      (id) => assetManager.cancelTask(id),
    ),
  );
  ipcMain.handle(channels.listManagedAssets, () => assetManager.listAssets());
  ipcMain.handle(channels.getOpenCodeInfo, () =>
    openCodeRuntime.runPromise(
      OpenCode.pipe(Effect.flatMap((service) => service.info)),
    ),
  );
  ipcMain.handle(channels.getOpenCodeInstallFolder, () => openCodeBinaryDirectory);
  ipcMain.handle(channels.getStudioMcpStatus, () =>
    openCodeRuntime.runPromise(StudioMcpBroker.pipe(Effect.flatMap((broker) => broker.status))),
  );
  ipcMain.handle(channels.getVisualEngineReport, () =>
    openCodeRuntime.runPromise(
      Effect.gen(function* () {
        const broker = yield* StudioMcpBroker;
        const collectReport =
          visualEngineReportCollector ??
          createVisualEngineReportCollector({
            listTools: () => Effect.runPromise(broker.listTools),
            callTool: (name, args, options) =>
              Effect.runPromise(broker.callTool(name, args, options)),
            toolActivity: () => Effect.runPromise(broker.toolActivity),
            mcpStatus: () => Effect.runPromise(broker.status),
            serverGeneration: () => Effect.runSync(broker.serverGeneration),
            assetManagerStatus: () => assetManager.status(),
            assetSystem: () => assetManager.getSystem().catch(() => null),
          });
        visualEngineReportCollector = collectReport;
        return yield* Effect.tryPromise({
          try: () => collectReport(true),
          catch: (cause) =>
            new DesktopMainError({
              message: "Failed to inspect visual engine capabilities",
              cause,
            }),
        });
      }),
    ),
  );
  ipcMain.handle(channels.getVersion, () => runMain(Effect.sync(() => app.getVersion())));
  ipcMain.handle(channels.getInstructionFiles, () =>
    findInstructionFiles({
      globalConfigDirectory: openCodeConfigDirectory(),
      home: app.getPath("home"),
    }),
  );
  ipcMain.handle(channels.readInstructions, () => readInstructions(openCodeConfigDirectory()));
  ipcMain.handle(channels.saveInstructions, (_event, text: unknown) =>
    Schema.decodeUnknownPromise(Schema.String)(text).then((value) =>
      saveInstructions(openCodeConfigDirectory(), value),
    ),
  );
  ipcMain.handle(channels.loadConfig, () => runMain(loadConfig));
  ipcMain.handle(channels.patchConfig, (_event, patch: unknown) => runMain(patchConfig(patch)));
  ipcMain.handle(channels.setSystemPrompt, (_event, input: unknown) =>
    runMain(
      Effect.gen(function* () {
        const systemPrompt = yield* Schema.decodeUnknown(Schema.NullOr(Schema.String))(input).pipe(
          Effect.mapError(
            (cause) => new DesktopMainError({ message: "System prompt is invalid", cause }),
          ),
        );
        yield* patchConfig({ systemPrompt });
        // OpenCode reads this file. The renderer reloads it once this has written the change.
        const configFile = join(openCodeConfigDirectory(), "opencode.json");
        yield* Effect.tryPromise({
          try: async () =>
            writeFile(configFile, withSystemPrompt(await readFile(configFile, "utf8"), systemPrompt)),
          catch: (cause) =>
            new DesktopMainError({ message: "Failed to apply the system prompt", cause }),
        });
      }),
    ),
  );
  // A newer read replaces one still running, so a closed place doesn't keep Studio busy.
  let explorerTreeRead: AbortController | null = null;
  ipcMain.handle(channels.syncExplorerTree, (event, studioId: unknown, request: unknown) =>
    queryStudio(async (callTool) => {
      const id = await Schema.decodeUnknownPromise(StudioKeySchema)(studioId);
      const options = await Schema.decodeUnknownPromise(ExplorerSyncRequestSchema)(request);
      explorerTreeRead?.abort();
      const read = new AbortController();
      explorerTreeRead = read;
      return syncExplorerTree(callTool, id, {
        ...options,
        signal: read.signal,
        onUpdate: (update) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send(channels.explorerTreeUpdate, { studioId: id, ...update });
          }
        },
      });
    }),
  );
  ipcMain.handle(channels.getExplorerNodeDetails, (_event, studioId: unknown, request: unknown) =>
    queryStudio(async (callTool) => {
      const details = await inspectExplorerNode(
        callTool,
        await Schema.decodeUnknownPromise(StudioKeySchema)(studioId),
        await Schema.decodeUnknownPromise(ExplorerDetailsRequestSchema)(request),
      );
      return details && Schema.decodeUnknownPromise(ExplorerNodeDetailsSchema)(details);
    }),
  );
  ipcMain.handle(channels.editExplorerObject, (_event, studioId: unknown, edit: unknown) =>
    openCodeRuntime.runPromise(
      Effect.gen(function* () {
        const id = yield* Schema.decodeUnknown(StudioKeySchema)(studioId);
        const request = yield* Schema.decodeUnknown(ExplorerEditSchema)(edit);
        const broker = yield* StudioMcpBroker;
        const result = yield* broker.editExplorerObject(id, request);
        if (!result.undoSnapshot) return result;
        const rollbackId = randomUUID();
        explorerRollbacks.set(rollbackId, {
          studioId: id,
          edit: request,
          snapshot: result.undoSnapshot,
        });
        while (explorerRollbacks.size > MAX_EXPLORER_ROLLBACKS) {
          const oldestId = explorerRollbacks.keys().next().value;
          if (typeof oldestId !== "string") break;
          explorerRollbacks.delete(oldestId);
        }
        return { ...result, rollbackId };
      }),
    ),
  );
  ipcMain.handle(
    channels.rollbackStudioExplorerEdit,
    (_event, studioId: unknown, changeId: unknown) =>
      openCodeRuntime.runPromise(
        Effect.gen(function* () {
          const id = yield* Schema.decodeUnknown(StudioKeySchema)(studioId);
          const rollbackId = yield* Schema.decodeUnknown(
            Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
          )(changeId);
          const change = explorerRollbacks.get(rollbackId);
          if (!change || change.studioId !== id) {
            throw new Error("This Explorer change is no longer available for rollback.");
          }
          const broker = yield* StudioMcpBroker;
          yield* broker.rollbackExplorerObject(id, change.edit, change.snapshot);
          explorerRollbacks.delete(rollbackId);
        }),
      ),
  );
  ipcMain.handle(
    channels.rollbackStudioScriptChange,
    (_event, studioId: unknown, changeId: unknown) =>
      openCodeRuntime.runPromise(
        Effect.gen(function* () {
          const id = yield* Schema.decodeUnknown(StudioKeySchema)(studioId);
          const change = yield* Schema.decodeUnknown(
            Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
          )(changeId);
          const broker = yield* StudioMcpBroker;
          yield* broker.rollbackScriptChange(id, change);
        }),
      ),
  );
  ipcMain.handle(
      channels.decideStudioAssetInsertion,
      (_event, studioId: unknown, assetId: unknown, approved: unknown) =>
        openCodeRuntime.runPromise(
          Effect.gen(function* () {
            const id = yield* Schema.decodeUnknown(StudioKeySchema)(studioId);
            if (typeof assetId !== "string" || !/^[1-9]\d{0,19}$/.test(assetId)) {
              throw new DesktopMainError({ message: "Asset ID must be a positive numeric Roblox ID." });
            }
            if (typeof approved !== "boolean") {
              throw new DesktopMainError({ message: "Asset insertion decision must be explicit." });
            }
            const broker = yield* StudioMcpBroker;
            return yield* broker.decideAssetInsertion(id, assetId, approved);
          }),
        ),
  );
  ipcMain.handle(channels.listPendingStudioScriptReviews, (_event, studioId: unknown) =>
    openCodeRuntime.runPromise(
      Effect.gen(function* () {
        const id = yield* Schema.decodeUnknown(StudioKeySchema)(studioId);
        const broker = yield* StudioMcpBroker;
        const reviews = yield* broker.listPendingScriptReviews(id);
        return reviews.map(({ id: reviewId, studioId: targetId, path, summary, diff, createdAt }) => ({
          id: reviewId,
          studioId: targetId,
          path,
          summary,
          diff,
          createdAt,
        }));
      }),
    ),
  );
  ipcMain.handle(channels.getStudioBuildPlan, (_event, studioId: unknown) =>
    openCodeRuntime.runPromise(
      Effect.gen(function* () {
        const id = yield* Schema.decodeUnknown(StudioKeySchema)(studioId);
        const broker = yield* StudioMcpBroker;
        const plan = yield* broker.getBuildPlan(id);
        if (!plan) return null;
        return {
          projectKey: plan.projectKey,
          tasks: plan.tasks.map(({ id: taskId, title, status }) => ({
            id: taskId,
            title,
            status,
          })),
          requiredChecks: plan.requiredChecks,
          checkResults: plan.checkResults,
          updatedAt: plan.updatedAt,
        };
      }),
    ),
  );
  ipcMain.handle(
    channels.decideStudioScriptReview,
    (_event, studioId: unknown, reviewId: unknown, approved: unknown) =>
      openCodeRuntime.runPromise(
        Effect.gen(function* () {
          const id = yield* Schema.decodeUnknown(StudioKeySchema)(studioId);
          const decisionId = yield* Schema.decodeUnknown(
            Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
          )(reviewId);
          if (typeof approved !== "boolean") {
            throw new DesktopMainError({ message: "Script review decision must be explicit." });
          }
          const broker = yield* StudioMcpBroker;
          return yield* broker.decideScriptChangeReview(id, decisionId, approved);
        }),
      ),
  );
  ipcMain.handle(channels.discoverStudioTargets, () =>
    queryStudio(async (callTool) =>
      Schema.decodeUnknownPromise(StudioTargetDiscoverySchema)(await discoverStudioTargets(callTool)),
    ),
  );
  ipcMain.handle(channels.selectStudioTarget, (_event, input: unknown) =>
    queryStudio(async (callTool) =>
      Schema.decodeUnknownPromise(StudioTargetSelectionSchema)(
        await selectStudioTarget(callTool, await Schema.decodeUnknownPromise(StudioKeySchema)(input)),
      ),
    ),
  );
  ipcMain.handle(channels.runRobloxRuntimeTest, (_event, studioId: unknown) =>
    queryStudio(async (callTool) =>
      runRobloxRuntimeTest(callTool, await Schema.decodeUnknownPromise(StudioKeySchema)(studioId)),
    ),
  );
  ipcMain.handle(channels.openUrl, (_event, rawUrl: string) =>
    runMain(
      parseExternalUrl(rawUrl).pipe(
        Effect.flatMap((url) =>
          Effect.tryPromise({
            try: () => shell.openExternal(url.href),
            catch: (cause) => new DesktopMainError({ message: "Failed to open URL", cause }),
          }),
        ),
      ),
    ),
  );
  ipcMain.handle(channels.openNotificationSettings, () => {
    const url = notificationSettingsUrl(process.platform, "ai.bloxbot.desktop");
    return url ? shell.openExternal(url) : undefined;
  });
  ipcMain.handle(channels.showSystemNotification, (_event, input: unknown) =>
    runMain(
      Schema.decodeUnknown(SystemNotificationSchema)(input).pipe(
        Effect.mapError(
          (cause) => new DesktopMainError({ message: "System notification is invalid", cause }),
        ),
        Effect.flatMap((notification) =>
          Effect.tryPromise({
            try: () => showSystemNotification(notification),
            catch: (cause) =>
              new DesktopMainError({ message: "Failed to show a system notification", cause }),
          }),
        ),
      ),
    ),
  );
  ipcMain.handle(channels.checkForUpdate, () =>
    runMain(
      Effect.gen(function* () {
        if (!app.isPackaged) return null;
        const result = yield* Effect.tryPromise({
          try: () => autoUpdater.checkForUpdates(),
          catch: (cause) =>
            new DesktopMainError({ message: "Failed to check for updates", cause }),
        });
        if (!result) return null;
        const body =
          typeof result.updateInfo.releaseNotes === "string" ? result.updateInfo.releaseNotes : null;
        return { version: result.updateInfo.version, body };
      }),
    ),
  );
  ipcMain.handle(channels.installUpdate, () =>
    runMain(
      Effect.gen(function* () {
        if (!app.isPackaged) {
          return yield* Effect.fail(
            new DesktopMainError({ message: "Updates are only available in packaged builds" }),
          );
        }
        yield* Effect.tryPromise({
          try: () => autoUpdater.downloadUpdate(),
          catch: (cause) =>
            new DesktopMainError({ message: "Failed to download the update", cause }),
        });
        yield* Effect.sync(() => autoUpdater.quitAndInstall());
      }),
    ),
  );
  ipcMain.handle(channels.relaunch, () =>
    runMain(
      Effect.sync(() => {
        app.relaunch();
        app.quit();
      }),
    ),
  );
});

function createWindow(): Effect.Effect<void, DesktopMainError> {
  return Effect.gen(function* () {
    const window = yield* Effect.try({
      try: () =>
        new BrowserWindow({
          title: "BloxBot",
          width: 920,
          height: 600,
          minWidth: 520,
          minHeight: 400,
          backgroundColor: "#ffffff",
          titleBarStyle: "hiddenInset",
          show: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            preload: join(currentDirectory, "..", "preload", "preload.mjs"),
            sandbox: true,
          },
        }),
      catch: (cause) => new DesktopMainError({ message: "Failed to create app window", cause }),
    });

    yield* Effect.sync(() => {
      mainWindow = window;
      window.webContents.setUserAgent(
        `${window.webContents.getUserAgent()} BloxBot/${app.getVersion()}`,
      );
      window.webContents.setWindowOpenHandler(({ url }) => {
        Effect.runFork(
          parseExternalUrl(url).pipe(
            Effect.flatMap((externalUrl) =>
              Effect.tryPromise({
                try: () => shell.openExternal(externalUrl.href),
                catch: (cause) =>
                  new DesktopMainError({ message: "Failed to open URL", cause }),
              }),
            ),
            Effect.catchAll(Effect.logWarning),
          ),
        );
        return { action: "deny" };
      });
      window.webContents.on("will-navigate", (event, url) => {
        const currentUrl = window.webContents.getURL();
        const shouldBlock = Effect.runSync(
          Effect.try({
            try: () => Boolean(currentUrl && new URL(url).origin !== new URL(currentUrl).origin),
            catch: () => true,
          }).pipe(Effect.catchAll(() => Effect.succeed(true))),
        );
        if (shouldBlock) event.preventDefault();
      });
      window.once("ready-to-show", () => Effect.runSync(Effect.sync(() => window.show())));
      window.on("closed", () =>
        Effect.runSync(
          Effect.sync(() => {
            if (mainWindow === window) mainWindow = null;
          }),
        ),
      );
    });

    yield* Effect.tryPromise({
      try: () =>
        process.env.VITE_DEV_SERVER_URL
          ? window.loadURL(process.env.VITE_DEV_SERVER_URL)
          : window.loadFile(join(currentDirectory, "..", "..", "dist", "index.html")),
      catch: (cause) => new DesktopMainError({ message: "Failed to load the app window", cause }),
    });
  });
}

const registerAppLifecycle = Effect.sync(() => {
  // Windows drops notifications from an app without this. It matches appId in electron-builder.yml.
  if (process.platform === "win32") app.setAppUserModelId("ai.bloxbot.desktop");

  app.on("window-all-closed", () =>
    Effect.runSync(
      Effect.sync(() => {
        handleLastWindowClosed(process.platform, {
          hideDock: () => app.dock?.hide(),
          quit: () => app.quit(),
        });
      }),
    ),
  );

  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    Effect.runFork(
      Effect.tryPromise({
        try: async () => {
          await assetManager.dispose();
          await openCodeRuntime.dispose();
        },
        catch: (cause) =>
          new DesktopMainError({ message: "Failed to stop the OpenCode runtime", cause }),
      }).pipe(
        Effect.catchAll(Effect.logError),
        Effect.ensuring(
          Effect.sync(() => {
            quitting = true;
            app.quit();
          }),
        ),
      ),
    );
  });
});

Effect.runFork(
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = true;
    });
    yield* registerAppLifecycle;
    yield* Effect.tryPromise({
      try: () => app.whenReady(),
      catch: (cause) => new DesktopMainError({ message: "Electron failed to become ready", cause }),
    });
    yield* registerIpcHandlers;
    yield* Effect.sync(() => Menu.setApplicationMenu(null));
    yield* createWindow();
    yield* Effect.sync(() =>
      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          Effect.runFork(
            createWindow().pipe(
              Effect.tapError((error) =>
                Effect.sync(() => reportMainError("main_create_window", error)),
              ),
              Effect.catchAll(Effect.logError),
            ),
          );
        }
      }),
    );
  }).pipe(
    Effect.tapError((error) => Effect.sync(() => reportMainError("main_startup", error))),
    Effect.catchAll(Effect.logError),
  ),
);
