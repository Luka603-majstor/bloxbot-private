import { Data, Effect, Schema } from "effect";
import {
  type ExplorerDetailsRequest,
  type ExplorerEdit,
  type ExplorerEditResult,
  ExplorerEditResultSchema,
  type ExplorerNodeDetails,
  ExplorerNodeDetailsSchema,
  type ExplorerSyncRequest,
  type ExplorerSyncResult,
  ExplorerSyncResultSchema,
} from "@/lib/explorer";
import { type AdaptiveSystemReport, AdaptiveSystemReportSchema } from "@/types/adaptive";
import {
  type AppConfig,
  AppConfigPatchSchema,
  AppConfigSchema,
  DEFAULT_APP_CONFIG,
  type DesktopApi,
  type InstructionFile,
  InstructionFileSchema,
  type OpenCodeInfo,
  OpenCodeInfoSchema,
  type OpenCodeStartupProgress,
  type StudioBuildPlan,
  type StudioMcpStatus,
  StudioMcpStatusSchema,
  type StudioScriptChangeReview,
  type SystemNotification,
  type UpdateInfo,
  UpdateInfoSchema,
} from "@/types/desktop";
import {
  type StudioTargetDiscovery,
  StudioTargetDiscoverySchema,
  type StudioTargetSelection,
  StudioTargetSelectionSchema,
} from "@/types/studioTarget";
import type { VisualEngineReport } from "@/types/visualEngine";
import { VisualEngineReportSchema } from "@/types/visualEngine";

const CONFIG_KEY = "bloxbot-config";
const DEFAULT_CONFIG: AppConfig = DEFAULT_APP_CONFIG;

export class DesktopError extends Data.TaggedError("DesktopError")<{
  message: string;
  cause?: unknown;
}> {}

interface DesktopEffects {
  readonly getAdaptiveSystemReport: Effect.Effect<AdaptiveSystemReport, DesktopError>;
  readonly getExplorerNodeDetails: (
    studioId: string,
    request: ExplorerDetailsRequest,
  ) => Effect.Effect<ExplorerNodeDetails | null, DesktopError>;
  readonly editExplorerObject: (
    studioId: string,
    edit: ExplorerEdit,
  ) => Effect.Effect<ExplorerEditResult, DesktopError>;
  readonly rollbackStudioExplorerEdit: (
    studioId: string,
    changeId: string,
  ) => Effect.Effect<void, DesktopError>;
  readonly rollbackStudioScriptChange: (
    studioId: string,
    changeId: string,
  ) => Effect.Effect<void, DesktopError>;
  readonly decideStudioAssetInsertion: (
    studioId: string,
    assetId: string,
    approved: boolean,
  ) => Effect.Effect<boolean, DesktopError>;
  readonly listPendingStudioScriptReviews: (
    studioId: string,
  ) => Effect.Effect<readonly StudioScriptChangeReview[], DesktopError>;
  readonly decideStudioScriptReview: (
    studioId: string,
    reviewId: string,
    approved: boolean,
  ) => Effect.Effect<boolean, DesktopError>;
  readonly getStudioBuildPlan: (
    studioId: string,
  ) => Effect.Effect<StudioBuildPlan | null, DesktopError>;
  readonly syncExplorerTree: (
    studioId: string,
    request: ExplorerSyncRequest,
  ) => Effect.Effect<ExplorerSyncResult, DesktopError>;
  readonly getOpenCodeInfo: Effect.Effect<OpenCodeInfo, DesktopError>;
  readonly getOpenCodeInstallFolder: Effect.Effect<string | null, DesktopError>;
  readonly getStudioMcpStatus: Effect.Effect<StudioMcpStatus, DesktopError>;
  readonly getVisualEngineReport: Effect.Effect<VisualEngineReport, DesktopError>;
  readonly getVersion: Effect.Effect<string, DesktopError>;
  readonly getInstructionFiles: Effect.Effect<readonly InstructionFile[], DesktopError>;
  readonly openUrl: (url: string) => Effect.Effect<void, DesktopError>;
  readonly showSystemNotification: (
    notification: SystemNotification,
  ) => Effect.Effect<boolean, DesktopError>;
  readonly loadConfig: Effect.Effect<AppConfig, DesktopError>;
  readonly patchConfig: (patch: Partial<AppConfig>) => Effect.Effect<void, DesktopError>;
  readonly setSystemPrompt: (systemPrompt: string | null) => Effect.Effect<void, DesktopError>;
  readonly checkForUpdate: Effect.Effect<UpdateInfo | null, DesktopError>;
  readonly installUpdate: Effect.Effect<void, DesktopError>;
  readonly relaunch: Effect.Effect<void, DesktopError>;
  readonly discoverStudioTargets: Effect.Effect<StudioTargetDiscovery, DesktopError>;
  readonly selectStudioTarget: (
    targetKey: string,
  ) => Effect.Effect<StudioTargetSelection, DesktopError>;
}

type StartupProgressListener = (progress: OpenCodeStartupProgress) => void;

const loadBrowserConfig = Effect.gen(function* () {
  const stored = yield* Effect.try({
    try: () => {
      const contents = window.localStorage.getItem(CONFIG_KEY);
      return contents ? (JSON.parse(contents) as unknown) : DEFAULT_CONFIG;
    },
    catch: (cause) => new DesktopError({ message: "Failed to load browser configuration", cause }),
  });
  const candidate =
    stored !== null && typeof stored === "object"
      ? { ...DEFAULT_CONFIG, ...stored }
      : DEFAULT_CONFIG;
  return yield* Schema.decodeUnknown(AppConfigSchema)(candidate).pipe(
    Effect.mapError(
      (cause) => new DesktopError({ message: "Browser configuration is invalid", cause }),
    ),
  );
}).pipe(Effect.catchAll(() => Effect.succeed(DEFAULT_CONFIG)));

const browserEffects: DesktopEffects = {
  getAdaptiveSystemReport: Effect.fail(
    new DesktopError({ message: "Hardware diagnostics require the BloxBot desktop app." }),
  ),
  getExplorerNodeDetails: () =>
    Effect.fail(new DesktopError({ message: "Explorer requires the desktop app." })),
  editExplorerObject: () =>
    Effect.fail(new DesktopError({ message: "Explorer requires the desktop app." })),
  rollbackStudioExplorerEdit: () =>
    Effect.fail(new DesktopError({ message: "Explorer rollback requires the desktop app." })),
  rollbackStudioScriptChange: () =>
    Effect.fail(new DesktopError({ message: "Script rollback requires the desktop app." })),
  decideStudioAssetInsertion: () =>
    Effect.fail(new DesktopError({ message: "Asset insertion review requires the desktop app." })),
  listPendingStudioScriptReviews: () =>
    Effect.fail(new DesktopError({ message: "Script review requires the desktop app." })),
  decideStudioScriptReview: () =>
    Effect.fail(new DesktopError({ message: "Script review requires the desktop app." })),
  getStudioBuildPlan: () =>
    Effect.fail(new DesktopError({ message: "The build plan requires the desktop app." })),
  syncExplorerTree: () =>
    Effect.fail(new DesktopError({ message: "Explorer requires the desktop app." })),
  getOpenCodeInfo: Effect.fail(
    new DesktopError({
      message: "The desktop service is unavailable. Start BloxBot with pnpm dev.",
    }),
  ),
  getOpenCodeInstallFolder: Effect.succeed(null),
  getStudioMcpStatus: Effect.succeed({ state: "starting" }),
  getVisualEngineReport: Effect.fail(
    new DesktopError({
      message: "Visual Intelligence requires the BloxBot desktop app.",
    }),
  ),
  getVersion: Effect.succeed("0.5.2"),
  getInstructionFiles: Effect.succeed([]),
  openUrl: (url) =>
    Effect.sync(() => window.open(url, "_blank", "noopener,noreferrer")).pipe(Effect.asVoid),
  showSystemNotification: () => Effect.succeed(false),
  loadConfig: loadBrowserConfig,
  patchConfig: (input) =>
    Effect.gen(function* () {
      const patch = yield* Schema.decodeUnknown(AppConfigPatchSchema)(input).pipe(
        Effect.mapError(
          (cause) => new DesktopError({ message: "Browser configuration patch is invalid", cause }),
        ),
      );
      const current = yield* loadBrowserConfig;
      yield* Effect.try({
        try: () =>
          window.localStorage.setItem(CONFIG_KEY, JSON.stringify({ ...current, ...patch })),
        catch: (cause) =>
          new DesktopError({ message: "Failed to save browser configuration", cause }),
      });
    }),
  setSystemPrompt: (systemPrompt) => browserEffects.patchConfig({ systemPrompt }),
  checkForUpdate: Effect.succeed(null),
  installUpdate: Effect.fail(
    new DesktopError({ message: "Updates are only available in the desktop app." }),
  ),
  relaunch: Effect.sync(() => window.location.reload()),
  discoverStudioTargets: Effect.fail(
    new DesktopError({ message: "Studio targets are only available in the desktop app." }),
  ),
  selectStudioTarget: () =>
    Effect.fail(
      new DesktopError({ message: "Studio targets are only available in the desktop app." }),
    ),
};

const invoke = <A>(message: string, operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      new DesktopError({
        message: cause instanceof Error ? `${message}: ${cause.message}` : message,
        cause,
      }),
  });

const decodeBridgeValue =
  <A, I>(message: string, schema: Schema.Schema<A, I>) =>
  <E>(effect: Effect.Effect<unknown, E>) =>
    effect.pipe(
      Effect.flatMap(Schema.decodeUnknown(schema)),
      Effect.mapError((cause) =>
        cause instanceof DesktopError ? cause : new DesktopError({ message, cause }),
      ),
    );

function makeBridgeEffects(api: DesktopApi): DesktopEffects {
  return {
    getAdaptiveSystemReport: invoke("Failed to inspect this computer", () =>
      api.getAdaptiveSystemReport(),
    ).pipe(decodeBridgeValue("Hardware report is invalid", AdaptiveSystemReportSchema)),
    getExplorerNodeDetails: (studioId, request) =>
      invoke("Failed to read this object from Studio", () =>
        api.getExplorerNodeDetails(studioId, request),
      ).pipe(
        decodeBridgeValue("Object details are invalid", Schema.NullOr(ExplorerNodeDetailsSchema)),
      ),
    editExplorerObject: (studioId, edit) =>
      invoke("Failed to change this object in Studio", () =>
        api.editExplorerObject(studioId, edit),
      ).pipe(decodeBridgeValue("Studio's answer is invalid", ExplorerEditResultSchema)),
    rollbackStudioExplorerEdit: (studioId, changeId) =>
      invoke("Failed to roll back this Explorer change", () =>
        api.rollbackStudioExplorerEdit(studioId, changeId),
      ),
    rollbackStudioScriptChange: (studioId, changeId) =>
      invoke("Failed to roll back the Studio script", () =>
        api.rollbackStudioScriptChange(studioId, changeId),
      ),
    decideStudioAssetInsertion: (studioId, assetId, approved) =>
      invoke("Failed to submit the asset insertion review", () =>
        api.decideStudioAssetInsertion(studioId, assetId, approved),
      ).pipe(decodeBridgeValue("Asset insertion review response is invalid", Schema.Boolean)),
    listPendingStudioScriptReviews: (studioId) =>
      invoke("Failed to load pending script reviews", () =>
        api.listPendingStudioScriptReviews(studioId),
      ).pipe(
        decodeBridgeValue(
          "Pending script reviews are invalid",
          Schema.Array(
            Schema.Struct({
              id: Schema.String,
              studioId: Schema.String,
              path: Schema.String,
              action: Schema.Literal("created", "modified"),
              summary: Schema.String,
              diff: Schema.String,
              createdAt: Schema.Number,
            }),
          ),
        ),
      ),
    decideStudioScriptReview: (studioId, reviewId, approved) =>
      invoke("Failed to submit the script review decision", () =>
        api.decideStudioScriptReview(studioId, reviewId, approved),
      ).pipe(decodeBridgeValue("Script review response is invalid", Schema.Boolean)),
    getStudioBuildPlan: (studioId) =>
      invoke("Failed to load the Studio build plan", () => api.getStudioBuildPlan(studioId)).pipe(
        decodeBridgeValue(
          "Studio build plan is invalid",
          Schema.NullOr(
            Schema.Struct({
              projectKey: Schema.String,
              tasks: Schema.Array(
                Schema.Struct({
                  id: Schema.String,
                  title: Schema.String,
                  status: Schema.Literal("pending", "in_progress", "completed"),
                }),
              ),
              requiredChecks: Schema.Array(Schema.String),
              checkResults: Schema.Array(
                Schema.Struct({
                  checkId: Schema.String,
                  toolName: Schema.String,
                  status: Schema.Literal("pass", "fail", "not_testable"),
                  evidence: Schema.String,
                  recordedAt: Schema.Number,
                }),
              ),
              updatedAt: Schema.Number,
            }),
          ),
        ),
      ),
    syncExplorerTree: (studioId, request) =>
      invoke("Failed to read Studio's instance tree", () =>
        api.syncExplorerTree(studioId, request),
      ).pipe(decodeBridgeValue("Studio's instance tree is invalid", ExplorerSyncResultSchema)),
    getOpenCodeInfo: invoke("Failed to get OpenCode connection details", () =>
      api.getOpenCodeInfo(),
    ).pipe(decodeBridgeValue("OpenCode connection details are invalid", OpenCodeInfoSchema)),
    getOpenCodeInstallFolder: invoke("Failed to get the OpenCode folder", () =>
      api.getOpenCodeInstallFolder(),
    ).pipe(decodeBridgeValue("OpenCode folder is invalid", Schema.NullOr(Schema.String))),
    getStudioMcpStatus: invoke("Failed to get the Studio MCP status", () =>
      api.getStudioMcpStatus(),
    ).pipe(decodeBridgeValue("Studio MCP status is invalid", StudioMcpStatusSchema)),
    getVisualEngineReport: invoke("Failed to inspect visual engine capabilities", () =>
      api.getVisualEngineReport(),
    ).pipe(decodeBridgeValue("Visual engine report is invalid", VisualEngineReportSchema)),
    getVersion: invoke("Failed to get the app version", () => api.getVersion()).pipe(
      decodeBridgeValue("Desktop app version is invalid", Schema.String),
    ),
    getInstructionFiles: invoke("Failed to read instruction files", () =>
      api.getInstructionFiles(),
    ).pipe(decodeBridgeValue("Instruction files are invalid", Schema.Array(InstructionFileSchema))),
    openUrl: (url) => invoke("Failed to open the URL", () => api.openUrl(url)),
    showSystemNotification: (notification) =>
      invoke("Failed to show a system notification", () =>
        api.showSystemNotification(notification),
      ).pipe(decodeBridgeValue("System notification result is invalid", Schema.Boolean)),
    loadConfig: invoke("Failed to load configuration", () => api.loadConfig()).pipe(
      decodeBridgeValue("Desktop configuration is invalid", AppConfigSchema),
    ),
    patchConfig: (patch) => invoke("Failed to save configuration", () => api.patchConfig(patch)),
    setSystemPrompt: (systemPrompt) =>
      invoke("Failed to save the system prompt", () => api.setSystemPrompt(systemPrompt)),
    checkForUpdate: invoke("Failed to check for updates", () => api.checkForUpdate()).pipe(
      decodeBridgeValue("Update information is invalid", Schema.NullOr(UpdateInfoSchema)),
    ),
    installUpdate: invoke("Failed to install the update", () => api.installUpdate()),
    relaunch: invoke("Failed to relaunch the app", () => api.relaunch()),
    discoverStudioTargets: invoke("Failed to discover Studio targets", () =>
      api.discoverStudioTargets(),
    ).pipe(decodeBridgeValue("Studio target discovery is invalid", StudioTargetDiscoverySchema)),
    selectStudioTarget: (targetKey) =>
      invoke("Failed to select the Studio target", () => api.selectStudioTarget(targetKey)).pipe(
        decodeBridgeValue("Studio target selection is invalid", StudioTargetSelectionSchema),
      ),
  };
}

export const desktopEffects: DesktopEffects = window.bloxbot
  ? makeBridgeEffects(window.bloxbot)
  : browserEffects;

const runPromise = <A>(effect: Effect.Effect<A, DesktopError>): Promise<A> =>
  Effect.runPromise(effect);

/** Promise-only adapter consumed by React and exposed by the Electron bridge contract. */
export const desktop: DesktopApi = {
  getAdaptiveSystemReport: () => runPromise(desktopEffects.getAdaptiveSystemReport),
  getAssetManagerStatus: () =>
    window.bloxbot?.getAssetManagerStatus() ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  startAssetManager: () =>
    window.bloxbot?.startAssetManager() ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  stopAssetManager: () =>
    window.bloxbot?.stopAssetManager() ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  getAssetManagerSystem: () =>
    window.bloxbot?.getAssetManagerSystem() ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  listAssetTasks: () =>
    window.bloxbot?.listAssetTasks() ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  listRecoverableAssetTasks: () =>
    window.bloxbot?.listRecoverableAssetTasks() ??
    Promise.reject(new Error("Task recovery requires the BloxBot desktop app.")),
  resumeAssetTask: (taskId) =>
    window.bloxbot?.resumeAssetTask(taskId) ??
    Promise.reject(new Error("Task recovery requires the BloxBot desktop app.")),
  listWorldAreas: () =>
    window.bloxbot?.listWorldAreas() ??
    Promise.reject(new Error("World area registry requires the BloxBot desktop app.")),
  getWorldArea: (areaKey) =>
    window.bloxbot?.getWorldArea(areaKey) ??
    Promise.reject(new Error("World area registry requires the BloxBot desktop app.")),
  getAssetHistory: (assetId) =>
    window.bloxbot?.getAssetHistory(assetId) ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  getManagedAssetPreview: (assetId) =>
    window.bloxbot?.getManagedAssetPreview(assetId) ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  getManagedAssetModel: (assetId) =>
    window.bloxbot?.getManagedAssetModel(assetId) ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  getLiveBlenderMcpStatus: () =>
    window.bloxbot?.getLiveBlenderMcpStatus() ??
    Promise.reject(new Error("Live Blender MCP requires the BloxBot desktop app.")),
  connectLiveBlenderMcp: () =>
    window.bloxbot?.connectLiveBlenderMcp() ??
    Promise.reject(new Error("Live Blender MCP requires the BloxBot desktop app.")),
  disconnectLiveBlenderMcp: () =>
    window.bloxbot?.disconnectLiveBlenderMcp() ??
    Promise.reject(new Error("Live Blender MCP requires the BloxBot desktop app.")),
  importManagedAsset: () =>
    window.bloxbot?.importManagedAsset() ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  exportManagedAsset: (assetId) =>
    window.bloxbot?.exportManagedAsset(assetId) ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  createAssetTask: (task) =>
    window.bloxbot?.createAssetTask(task) ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  createAgentTask: (agentId, task) =>
    window.bloxbot?.createAgentTask(agentId, task) ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  runRobloxRuntimeTest: (studioId) =>
    window.bloxbot?.runRobloxRuntimeTest(studioId) ??
    Promise.reject(
      new Error("Roblox runtime tests require the BloxBot desktop app and Studio MCP."),
    ),
  cancelAssetTask: (taskId) =>
    window.bloxbot?.cancelAssetTask(taskId) ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  listManagedAssets: () =>
    window.bloxbot?.listManagedAssets() ??
    Promise.reject(new Error("Asset Manager requires the BloxBot desktop app.")),
  syncExplorerTree: (studioId, request) =>
    runPromise(desktopEffects.syncExplorerTree(studioId, request)),
  // Trees are large and come from our own main process, so these aren't decoded one by one.
  onExplorerTreeUpdate: (listener) => window.bloxbot?.onExplorerTreeUpdate(listener) ?? (() => {}),
  readInstructions: () => window.bloxbot?.readInstructions() ?? Promise.resolve(""),
  saveInstructions: (text) => window.bloxbot?.saveInstructions(text) ?? Promise.resolve(),
  getExplorerNodeDetails: (studioId, request) =>
    runPromise(desktopEffects.getExplorerNodeDetails(studioId, request)),
  editExplorerObject: (studioId, edit) =>
    runPromise(desktopEffects.editExplorerObject(studioId, edit)),
  rollbackStudioExplorerEdit: (studioId, changeId) =>
    runPromise(desktopEffects.rollbackStudioExplorerEdit(studioId, changeId)),
  rollbackStudioScriptChange: (studioId, changeId) =>
    runPromise(desktopEffects.rollbackStudioScriptChange(studioId, changeId)),
  decideStudioAssetInsertion: (studioId, assetId, approved) =>
    runPromise(desktopEffects.decideStudioAssetInsertion(studioId, assetId, approved)),
  listPendingStudioScriptReviews: (studioId) =>
    runPromise(desktopEffects.listPendingStudioScriptReviews(studioId)),
  decideStudioScriptReview: (studioId, reviewId, approved) =>
    runPromise(desktopEffects.decideStudioScriptReview(studioId, reviewId, approved)),
  getStudioBuildPlan: (studioId) => runPromise(desktopEffects.getStudioBuildPlan(studioId)),
  getOpenCodeInfo: () => runPromise(desktopEffects.getOpenCodeInfo),
  getOpenCodeInstallFolder: () => runPromise(desktopEffects.getOpenCodeInstallFolder),
  getStudioMcpStatus: () => runPromise(desktopEffects.getStudioMcpStatus),
  getVisualEngineReport: () => runPromise(desktopEffects.getVisualEngineReport),
  onOpenCodeStartupProgress: (listener: StartupProgressListener) =>
    window.bloxbot?.onOpenCodeStartupProgress(listener) ?? (() => {}),
  getVersion: () => runPromise(desktopEffects.getVersion),
  getInstructionFiles: () => runPromise(desktopEffects.getInstructionFiles),
  openUrl: (url) => runPromise(desktopEffects.openUrl(url)),
  showSystemNotification: (notification) =>
    runPromise(desktopEffects.showSystemNotification(notification)),
  onSystemNotificationClick: (listener) =>
    window.bloxbot?.onSystemNotificationClick(listener) ?? (() => {}),
  openNotificationSettings: () => window.bloxbot?.openNotificationSettings() ?? Promise.resolve(),
  loadConfig: () => runPromise(desktopEffects.loadConfig),
  patchConfig: (patch) => runPromise(desktopEffects.patchConfig(patch)),
  setSystemPrompt: (systemPrompt) => runPromise(desktopEffects.setSystemPrompt(systemPrompt)),
  checkForUpdate: () => runPromise(desktopEffects.checkForUpdate),
  installUpdate: () => runPromise(desktopEffects.installUpdate),
  relaunch: () => runPromise(desktopEffects.relaunch),
  discoverStudioTargets: () => runPromise(desktopEffects.discoverStudioTargets),
  selectStudioTarget: (targetKey) => runPromise(desktopEffects.selectStudioTarget(targetKey)),
  onMainError: (listener) => window.bloxbot?.onMainError(listener) ?? (() => {}),
};
