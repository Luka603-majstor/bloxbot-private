import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  isInitializeRequest,
  ListToolsRequestSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { Context, Data, Effect, Layer, Schedule } from "effect";

import { checkToolPermission, sanitizeLogOutput } from "../visual-engine/mcp/RobloxPermissions";
import { RobloxToolExecutor } from "../visual-engine/mcp/RobloxToolExecutor";
import {
  planVisualScene,
  visualScenePlanningTool,
  VISUAL_SCENE_PLANNING_TOOL_NAME,
} from "../visual-engine/VisualScenePlanningTool";
import {
  planVisualProduction,
  visualProductionPlanningTool,
  VISUAL_PRODUCTION_PLANNING_TOOL_NAME,
} from "../visual-engine/VisualProductionPlanner";
import {
  planVisualGameProduction,
  visualGameProductionWorkflowTool,
  VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME,
} from "../visual-engine/VisualGameProductionWorkflow";
import {
  ADVANCED_3D_MODELING_TOOL_NAME,
  ASSET_SCRIPT_INSPECTION_TOOL_NAME,
  assetScriptInspectionTool,
  advanced3DModelingTool,
  inspectAssetScriptsTool,
  MODEL_GEOMETRY_VALIDATION_TOOL_NAME,
  modelGeometryValidationTool,
  planAdvanced3DModelTool,
  validateModelGeometryTool,
} from "../visual-engine/Advanced3DModelingTool";
import {
  analyzeVisualPerformance,
  performanceSnapshotFromResult,
  type PerformanceSnapshot,
  visualPerformanceAnalysisTool,
  VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME,
} from "../visual-engine/VisualPerformanceAnalyzer";
import {
  analyzeLuauImpactTool,
  LUAU_IMPACT_ANALYSIS_TOOL_NAME,
  luauImpactAnalysisTool,
} from "../visual-engine/LuauImpactAnalyzer";
import {
  analyzeLuauDiagnosticsTool,
  LUAU_DIAGNOSTICS_TOOL_NAME,
  luauDiagnosticsTool,
} from "../visual-engine/LuauDiagnostics";
import {
  type BuildPlan,
  type BuildCheckResult,
  type BuildTask,
  type PendingScriptReview,
  PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
  previewScriptChangeTool,
  RECORD_BUILD_PLAN_TOOL_NAME,
  recordBuildPlanTool,
  RUN_BUILD_CHECK_TOOL_NAME,
  runBuildCheckTool,
  classifyBuildCheckResult,
  sourceDiff,
  UPDATE_BUILD_TASK_TOOL_NAME,
  updateBuildTaskTool,
  validateBuildPlanInput,
} from "../visual-engine/ProductionWorkflowTools";
import {
  rankAssetSearchResults,
  type RawAssetSearchResult,
} from "../visual-engine/decision/AssetSearchRanker";
import {
  editExplorerObject as applyExplorerObjectEdit,
  mcpData,
  rollbackExplorerObject as applyExplorerObjectRollback,
} from "../studioQueries";
import type { ExplorerEdit, ExplorerEditUndoSnapshot, ExplorerEditResult } from "../../src/lib/explorer";
import type {
  AssetSearchCategory,
  AssetSearchQuery,
} from "../visual-engine/planner/VisualPlanTypes";
import type { AssetTask, StudioMcpStatus } from "../../src/types/desktop";
import {
  BLENDER_ASSET_FEATURES,
  BLENDER_ASSET_PROFILES,
  BLENDER_ASSET_STYLES,
  type BlenderAssetFeature,
  type BlenderAssetProfile,
  type BlenderAssetStyle,
} from "../../src/lib/blenderAssetProfiles";
import {
  resolveStudioMcpHelper,
  type StudioMcpHelper,
  type StudioMcpHelperProbe,
} from "../studioMcpHelper";
import {
  LIVE_BLENDER_TOOL_PREFIX,
  type LiveBlenderMcp,
  type LiveBlenderStatus,
} from "./BlenderMcpBridge";

const LOOPBACK = "127.0.0.1";

export class StudioMcpBrokerError extends Data.TaggedError("StudioMcpBrokerError")<{
  message: string;
  cause?: unknown;
}> {}

/** Studio's MCP helper isn't installed where Studio puts it. */
export class StudioMcpNotInstalledError extends Data.TaggedError("StudioMcpNotInstalledError")<{
  message: string;
}> {}

/** The helper started but the MCP connection failed. Carries its stderr and exit status. */
export class StudioMcpConnectError extends Data.TaggedError("StudioMcpConnectError")<{
  message: string;
  cause: unknown;
}> {}

export type StudioMcpStartFailureReason = "not_installed" | "closed";

export class StudioMcpStartFailure extends Data.TaggedError("StudioMcpStartFailure")<{
  reason: StudioMcpStartFailureReason;
  cause: unknown;
}> {}

export function classifyStudioMcpStartFailure(cause: unknown): StudioMcpStartFailureReason {
  if (cause instanceof StudioMcpNotInstalledError) return "not_installed";
  // A spawn ENOENT means the helper command itself doesn't exist.
  if (cause !== null && typeof cause === "object" && "code" in cause && cause.code === "ENOENT") {
    return "not_installed";
  }
  return "closed";
}

/**
 * Retries for Studio's MCP helper at startup: five attempts over about 30 seconds (2, 4, 8
 * and 16 seconds apart), which rides out a helper that closes while Studio updates or launches.
 */
export const studioMcpStartSchedule = Schedule.exponential("2 seconds").pipe(
  Schedule.intersect(Schedule.recurs(4)),
);

export interface StudioMcpBrokerInfo {
  url: string;
}

/** One tool call seen by the broker, kept briefly so the UI can show running work. */
export interface StudioToolCallRecord {
  id: string;
  name: string;
  startedAt: number;
  finishedAt: number | null;
  isError: boolean | null;
  error: string | null;
  studioId: string | null;
}

export interface StudioMcpUpstream {
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult>;
  serverGeneration?(): number;
  close(): Promise<void>;
  listTools(): Promise<{ tools: Tool[] }>;
  onToolsChanged(listener: () => void): void;
  /** Called when the upstream connection closes on its own. */
  onClose?(listener: () => void): void;
  /** Resolves once the upstream can serve requests. The broker refuses new sessions until then. */
  ready?(): Promise<unknown>;
  status?(): StudioMcpStatus;
}

const BLENDER_ASSET_TASK_ID = /^[a-f0-9]{32}$/;

export interface LocalBlenderAssetRequest {
  name: string;
  profile: BlenderAssetProfile;
  style?: BlenderAssetStyle;
  width?: number;
  height?: number;
  depth?: number;
  floors?: number;
  format?: "glb" | "fbx" | "both";
  seed?: number;
  features?: BlenderAssetFeature[];
}

export interface LocalBlenderAssetTasks {
  submit(request: LocalBlenderAssetRequest): Promise<AssetTask>;
  get(taskId: string): Promise<AssetTask>;
}

const blenderAssetGenerationTool: Tool = {
  name: "bloxbot_generate_blender_asset",
  description:
    "Queue a local Blender asset from a bounded profile specification. This runs BloxBot's trusted templates only; it does not execute Python supplied by the model, modify Roblox Studio, upload, or publish. The result remains local for review and explicit import.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["name", "profile"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 64 },
        profile: { type: "string", enum: BLENDER_ASSET_PROFILES },
        style: { type: "string", enum: BLENDER_ASSET_STYLES },
      width: { type: "number", minimum: 4, maximum: 64 },
      height: { type: "number", minimum: 4, maximum: 80 },
      depth: { type: "number", minimum: 4, maximum: 64 },
      floors: { type: "integer", minimum: 1, maximum: 12 },
      format: { type: "string", enum: ["glb", "fbx", "both"] },
      seed: { type: "integer", minimum: 0, maximum: 2_147_483_647 },
      features: { type: "array", uniqueItems: true, maxItems: BLENDER_ASSET_FEATURES.length, items: {
        type: "string",
        enum: BLENDER_ASSET_FEATURES,
      } },
    },
  },
};

const blenderAssetTaskStatusTool: Tool = {
  name: "bloxbot_get_blender_asset_task",
  description:
    "Read the status and verified result of a local Blender asset task returned by bloxbot_generate_blender_asset.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["task_id"],
    properties: {
      task_id: { type: "string", pattern: "^[a-f0-9]{32}$" },
    },
  },
};

const blenderMcpConnectTool: Tool = {
  name: "bloxbot_connect_live_blender",
  description:
    "Connect BloxBot to the user's already-running Blender MCP add-on. Uses the locally installed mcp-for-blender server in offline mode with its safe-code checks enabled and server telemetry disabled. Does not install software or start Blender; the add-on's separate telemetry consent remains user-controlled.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
};

const blenderMcpStatusTool: Tool = {
  name: "bloxbot_live_blender_status",
  description:
    "Check whether BloxBot is connected to the live Blender MCP add-on and how many Blender tools were discovered.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
};

const blenderMcpDisconnectTool: Tool = {
  name: "bloxbot_disconnect_live_blender",
  description: "Close BloxBot's optional local Blender MCP connection.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
};

export interface StudioMcpBrokerService {
  readonly info: StudioMcpBrokerInfo;
  /** Changes whenever the upstream Studio helper connects or reconnects. */
  readonly serverGeneration: Effect.Effect<number>;
  readonly callTool: (
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Effect.Effect<CallToolResult, StudioMcpBrokerError>;
  readonly rollbackScriptChange: (
    studioId: string,
    changeId: string,
  ) => Effect.Effect<void, StudioMcpBrokerError>;
  readonly editExplorerObject: (
    studioId: string,
    edit: ExplorerEdit,
  ) => Effect.Effect<ExplorerEditResult, StudioMcpBrokerError>;
  readonly rollbackExplorerObject: (
    studioId: string,
    edit: ExplorerEdit,
    snapshot: ExplorerEditUndoSnapshot,
  ) => Effect.Effect<void, StudioMcpBrokerError>;
  readonly decideAssetInsertion: (
    studioId: string,
    assetId: string,
    approved: boolean,
  ) => Effect.Effect<boolean>;
  readonly listPendingScriptReviews: (
    studioId: string,
  ) => Effect.Effect<readonly PendingScriptReview[]>;
  readonly decideScriptChangeReview: (
    studioId: string,
    reviewId: string,
    approved: boolean,
  ) => Effect.Effect<boolean>;
  readonly getBuildPlan: (studioId: string) => Effect.Effect<BuildPlan | null>;
  readonly status: Effect.Effect<StudioMcpStatus>;
  /** The tools Studio's MCP server currently advertises. Fails when it is unreachable. */
  readonly listTools: Effect.Effect<{ tools: Tool[] }, StudioMcpBrokerError>;
  /** Recent and in-flight tool calls, newest first. */
  readonly toolActivity: Effect.Effect<readonly StudioToolCallRecord[]>;
}

export class StudioMcpBroker extends Context.Tag("@bloxbot/StudioMcpBroker")<
  StudioMcpBroker,
  StudioMcpBrokerService
>() {}

class SdkStudioMcpUpstream implements StudioMcpUpstream {
  private readonly client = new Client(
    { name: "BloxBot", version: "1.0.0" },
    { capabilities: {} },
  );

  private constructor() {}

  static async connect(helper: StudioMcpHelper, cwd: string): Promise<SdkStudioMcpUpstream> {
    const { installPath, source } = helper;
    const [executable, ...args] = helper.command;
    if (!executable) throw new Error("Studio MCP command is empty");
    if (installPath && !(await exists(installPath))) {
      throw new StudioMcpNotInstalledError({
        message: `Studio MCP helper not found at ${installPath}`,
      });
    }
    if (source) process.stderr.write(`[studio-mcp] starting helper source=${source}\n`);
    // Spawned directly, not through a shell, so paths with spaces need no quoting.
    const transport = new ObservedStdioClientTransport({
      command: executable,
      args,
      cwd,
      stderr: "pipe",
    });
    let stderrTail = "";
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      const message = sanitizeLogOutput(chunk.toString().trimEnd());
      if (!message) return;
      process.stderr.write(`[studio-mcp] helper stderr received (${Buffer.byteLength(message)} bytes)\n`);
      stderrTail = `${stderrTail}\n${message}`.slice(-STDERR_TAIL_LENGTH);
    });
    const upstream = new SdkStudioMcpUpstream();
    try {
      await upstream.client.connect(transport);
    } catch (cause) {
      await transport.close().catch(() => undefined);
      if (classifyStudioMcpStartFailure(cause) === "not_installed") throw cause;
      throw new StudioMcpConnectError({
        message: describeConnectFailure(cause, transport.exit, stderrTail, source),
        cause,
      });
    }
    return upstream;
  }

  onClose(listener: () => void): void {
    this.client.onclose = listener;
  }

  onToolsChanged(listener: () => void): void {
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, listener);
  }

  async listTools() {
    return this.client.listTools();
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult> {
    const startedAt = performance.now();
    process.stderr.write(`[studio-mcp] call ${name}\n`);
    const result = await this.client.callTool(
      { name, arguments: args },
      CallToolResultSchema,
      options,
    );
    const parsed = CallToolResultSchema.parse(result);
    const summary = summarizeToolResult(name, parsed);
    process.stderr.write(
      `[studio-mcp] result ${name} ${Math.round(performance.now() - startedAt)}ms${summary}\n`,
    );
    return parsed;
  }

  async close() {
    await this.client.close();
  }
}

const STDERR_TAIL_LENGTH = 300;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

interface ProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** Keeps the helper's exit status, which the SDK drops, so start failures can report it. */
class ObservedStdioClientTransport extends StdioClientTransport {
  exit: ProcessExit | undefined;

  override async start(): Promise<void> {
    await super.start();
    const child = (this as unknown as { _process?: ChildProcess })._process;
    child?.once("exit", (code, signal) => {
      this.exit = { code, signal };
    });
  }
}

export function describeConnectFailure(
  cause: unknown,
  exit: ProcessExit | undefined,
  stderr: string,
  helperSource: StudioMcpHelper["source"] = null,
): string {
  const details: string[] = [];
  // Which way the Windows helper was found. Never a path, since this goes into error reports.
  if (helperSource) details.push(`helper_source: ${helperSource}`);
  if (exit?.code != null) details.push(`exit code ${exit.code}`);
  if (exit?.signal) details.push(`signal ${exit.signal}`);
  const trimmed = sanitizeLogOutput(stderr).trim().replace(/\s+/g, " ");
  if (trimmed) details.push(`stderr: ${trimmed}`);
  const message = sanitizeLogOutput(cause instanceof Error ? cause.message : String(cause));
  return details.length > 0 ? `${message} (${details.join(", ")})` : message;
}

interface StudioMcpConnectionOptions {
  /** Least time between on-demand reconnects once the startup attempts are over. */
  reconnectIntervalMs?: number;
  now?: () => number;
}

/**
 * The broker's single upstream. It connects to Studio's MCP helper, reconnects on demand if
 * the helper closes or never started, and tracks a status the renderer can show.
 */
export class StudioMcpConnection implements StudioMcpUpstream {
  private current: StudioMcpUpstream | undefined;
  private pending: Promise<StudioMcpUpstream> | undefined;
  private state: StudioMcpStatus["state"] = "starting";
  private startupFinished = false;
  private closed = false;
  private lastAttemptAt = Number.NEGATIVE_INFINITY;
  private lastError: unknown = new Error("Studio MCP is still starting");
  private readonly toolsListeners = new Set<() => void>();
  private generation = 0;
  private readonly reconnectIntervalMs: number;
  private readonly now: () => number;

  constructor(
    private readonly connectUpstream: () => Promise<StudioMcpUpstream>,
    options: StudioMcpConnectionOptions = {},
  ) {
    this.reconnectIntervalMs = options.reconnectIntervalMs ?? 5_000;
    this.now = options.now ?? Date.now;
  }

  status(): StudioMcpStatus {
    return { state: this.state };
  }

  sessionGeneration(): number {
    return this.generation;
  }

  serverGeneration(): number {
    return this.generation;
  }

  /** Makes one connection attempt, shared by everyone who asks while it runs. */
  attempt(): Promise<StudioMcpUpstream> {
    if (this.current) return Promise.resolve(this.current);
    if (this.pending) return this.pending;
    this.lastAttemptAt = this.now();
    const pending = this.connectUpstream().then(
      async (upstream) => {
        if (this.closed) {
          await upstream.close();
          throw new Error("Studio MCP connection closed");
        }
        this.current = upstream;
        this.generation += 1;
        this.state = "connected";
        upstream.onToolsChanged(() => {
          for (const listener of this.toolsListeners) listener();
        });
        upstream.onClose?.(() => {
          if (this.current !== upstream) return;
          this.current = undefined;
          this.generation += 1;
          this.lastError = new Error("Studio MCP helper closed");
          if (this.startupFinished) this.state = "unavailable";
        });
        return upstream;
      },
      (cause: unknown) => {
        this.lastError = cause;
        if (this.startupFinished) this.state = stateForFailure(cause);
        throw cause;
      },
    );
    this.pending = pending;
    pending
      .finally(() => {
        if (this.pending === pending) this.pending = undefined;
      })
      .catch(() => undefined);
    return pending;
  }

  /** Records how the startup attempts ended. Later requests reconnect on demand. */
  finishStartup(failure: StudioMcpStartFailure | null): void {
    this.startupFinished = true;
    if (failure) this.state = failure.reason === "not_installed" ? "not_installed" : "unavailable";
    else if (this.current) this.state = "connected";
  }

  /**
   * Returns a connected upstream, or fails fast. While the startup retries run, requests join
   * an attempt in flight instead of starting their own. After that, requests reconnect at most
   * once per interval so a polling client can't spawn a helper on every call.
   */
  async ready(): Promise<StudioMcpUpstream> {
    if (this.current) return this.current;
    if (this.pending) return this.pending;
    if (this.closed || !this.startupFinished) throw this.lastError;
    if (this.now() - this.lastAttemptAt < this.reconnectIntervalMs) throw this.lastError;
    return this.attempt();
  }

  onToolsChanged(listener: () => void): void {
    this.toolsListeners.add(listener);
  }

  async listTools() {
    return (await this.ready()).listTools();
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult> {
    return (await this.ready()).callTool(name, args, options);
  }

  async close(): Promise<void> {
    this.closed = true;
    const current = this.current;
    this.current = undefined;
    await current?.close();
  }
}

function stateForFailure(cause: unknown): StudioMcpStatus["state"] {
  return classifyStudioMcpStartFailure(cause) === "not_installed" ? "not_installed" : "unavailable";
}

export interface StudioMcpStartupOptions {
  schedule?: Schedule.Schedule<unknown, StudioMcpStartFailure>;
  /** Called once if every attempt failed for a reason worth reporting. */
  onFailure?: (error: StudioMcpBrokerError) => void;
}

/**
 * Connects to Studio's MCP helper at startup, retrying closes on a bounded schedule. A missing
 * helper isn't retried or reported, since that only means Studio isn't installed.
 */
export function runStudioMcpStartup(
  connection: StudioMcpConnection,
  options: StudioMcpStartupOptions = {},
): Effect.Effect<void> {
  return Effect.tryPromise({
    try: () => connection.attempt(),
    catch: (cause) =>
      new StudioMcpStartFailure({ reason: classifyStudioMcpStartFailure(cause), cause }),
  }).pipe(
    Effect.tapError((failure) =>
      Effect.logWarning(`[studio-mcp] start attempt failed reason=${failure.reason}`),
    ),
    Effect.retry({
      schedule: options.schedule ?? studioMcpStartSchedule,
      while: (failure) => failure.reason !== "not_installed",
    }),
    Effect.matchEffect({
      onSuccess: () => Effect.sync(() => connection.finishStartup(null)),
      onFailure: (failure) =>
        Effect.sync(() => {
          connection.finishStartup(failure);
          if (failure.reason === "not_installed") return;
          options.onFailure?.(
            new StudioMcpBrokerError({
              message: "Failed to connect to Studio MCP at startup",
              cause: failure.cause,
            }),
          );
        }),
    }),
  );
}

function summarizeToolResult(name: string, result: CallToolResult): string {
  if (name !== "list_roblox_studios") return result.isError ? " error=true" : "";
  const text = result.content.find(
    (part): part is Extract<(typeof result.content)[number], { type: "text" }> =>
      part.type === "text",
  )?.text;
  if (!text) return ` error=${result.isError === true} studios=unknown`;
  try {
    const value = JSON.parse(text) as { studios?: unknown[] };
    return ` error=${result.isError === true} studios=${Array.isArray(value.studios) ? value.studios.length : "unknown"}`;
  } catch {
    return ` error=${result.isError === true} studios=unparseable`;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buffer);
  }
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function reject(res: ServerResponse, statusCode: number, message: string) {
  res.writeHead(statusCode, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32_000, message }, id: null }));
}

interface BrokerResource extends StudioMcpBrokerService {
  close(): Promise<void>;
}

const MAX_TIMELINE_SOURCE_LENGTH = 250_000;
const MAX_TIMELINE_SNAPSHOTS = 50;
const MAX_PENDING_ASSET_APPROVALS = 20;
const ASSET_APPROVAL_TIMEOUT_MS = 120_000;
const MAX_PENDING_SCRIPT_REVIEWS = 10;
const MAX_BUILD_PLANS = 100;
const MAX_SCRIPT_REVIEW_SOURCE_LENGTH = 250_000;

interface PendingAssetApproval {
  finish(approved: boolean): void;
}

interface PendingScriptChangeApproval {
  review: PendingScriptReview;
  finish(approved: boolean): void;
}

interface ScriptChangeSnapshot {
  id: string;
  studioId: string;
  path: string;
  before: string;
  after: string;
}

async function loadBuildPlans(filePath?: string): Promise<Map<string, BuildPlan>> {
  const plans = new Map<string, BuildPlan>();
  if (!filePath) return plans;
  let contents: string;
  try {
    contents = await readFile(filePath, "utf8");
  } catch (cause) {
    if (cause !== null && typeof cause === "object" && "code" in cause && cause.code === "ENOENT") {
      return plans;
    }
    throw cause;
  }
  const parsed: unknown = JSON.parse(contents);
  if (!Array.isArray(parsed) || parsed.length > MAX_BUILD_PLANS) {
    throw new Error("The saved Studio workflow plan file has an invalid format.");
  }
  for (const [index, item] of parsed.entries()) {
    if (
      !isRecord(item) ||
      typeof item.studioId !== "string" ||
      !item.studioId ||
      typeof item.projectKey !== "string" ||
      !item.projectKey ||
      item.studioId.length > 512 ||
      item.projectKey.length > 256 ||
      typeof item.updatedAt !== "number" ||
      !Number.isFinite(item.updatedAt) ||
      !Array.isArray(item.tasks) ||
      item.tasks.length === 0 ||
      item.tasks.length > 100 ||
      !Array.isArray(item.requiredChecks) ||
      item.requiredChecks.length > 40 ||
      item.requiredChecks.some(
        (check) => typeof check !== "string" || !check.trim() || check.length > 256,
      )
    ) {
      throw new Error(`Saved Studio workflow plan ${index + 1} is invalid.`);
    }
    const requiredChecks = item.requiredChecks as string[];
    const tasks = item.tasks.map((task): BuildTask => {
      if (
        !isRecord(task) ||
        typeof task.id !== "string" ||
        !task.id.trim() ||
        task.id.length > 128 ||
        typeof task.title !== "string" ||
        !task.title.trim() ||
        task.title.length > 500 ||
        (task.status !== "pending" &&
          task.status !== "in_progress" &&
          task.status !== "completed")
      ) {
        throw new Error(`Saved Studio workflow plan ${index + 1} contains an invalid task.`);
      }
      return { id: task.id, title: task.title, status: task.status };
    });
    const rawCheckResults = item.checkResults ?? [];
    if (!Array.isArray(rawCheckResults) || rawCheckResults.length > 40) {
      throw new Error(`Saved Studio workflow plan ${index + 1} has invalid check results.`);
    }
    const checkResults = rawCheckResults.map((result): BuildCheckResult => {
      if (
        !isRecord(result) ||
        typeof result.checkId !== "string" ||
        !requiredChecks.includes(result.checkId) ||
        typeof result.toolName !== "string" ||
        result.toolName.length > 256 ||
        (result.status !== "pass" &&
          result.status !== "fail" &&
          result.status !== "not_testable") ||
        typeof result.evidence !== "string" ||
        result.evidence.length > 4_000 ||
        typeof result.recordedAt !== "number" ||
        !Number.isFinite(result.recordedAt)
      ) {
        throw new Error(`Saved Studio workflow plan ${index + 1} contains an invalid check result.`);
      }
      return {
        checkId: result.checkId,
        toolName: result.toolName,
        status: result.status,
        evidence: result.evidence,
        recordedAt: result.recordedAt,
      };
    });
    plans.set(item.studioId, {
      studioId: item.studioId,
      projectKey: item.projectKey,
      tasks,
      requiredChecks,
      checkResults,
      updatedAt: item.updatedAt,
    });
  }
  return plans;
}

async function persistBuildPlans(filePath: string | undefined, plans: readonly BuildPlan[]) {
  if (!filePath) return;
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  try {
    await writeFile(temporaryPath, JSON.stringify(plans, null, 2), {
      encoding: "utf8",
      flag: "wx",
    });
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function textFromResult(result: CallToolResult): string | null {
  const text = result.content
    .filter((part): part is Extract<(typeof result.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  if (!text || result.isError) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && "source" in parsed) {
      const source = parsed.source;
      return typeof source === "string" ? source : null;
    }
  } catch {
    // script_read may return the source as plain text.
  }
  return text;
}

function errorTextFromResult(result: CallToolResult): string | null {
  const text = result.content
    .filter((part): part is Extract<(typeof result.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  return text || null;
}

function getScriptPath(args: Record<string, unknown>): string | null {
  for (const key of ["script_path", "path", "target_path"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0 && value.length <= 2048) {
      return value.trim();
    }
  }
  return null;
}

function getStudioId(args: Record<string, unknown>): string | null {
  const value = args.studio_id;
  return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : null;
}

function isToolName(name: string, tool: string): boolean {
  return name === tool || name.endsWith(`_${tool}`) || name.endsWith(`-${tool}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseLocalBlenderAssetRequest(value: unknown): LocalBlenderAssetRequest {
  if (!isRecord(value)) throw new Error("Asset input must be an object.");
  const allowed = new Set([
    "name",
    "profile",
    "style",
    "width",
    "height",
    "depth",
    "floors",
    "format",
    "seed",
    "features",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error("Asset input contains unsupported fields.");
  }
  if (
    typeof value.name !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}[A-Za-z0-9]$|^[A-Za-z0-9]$/.test(value.name)
  ) {
    throw new Error("name must contain 1–64 safe filename characters.");
  }
  if (
    typeof value.profile !== "string" ||
    !BLENDER_ASSET_PROFILES.includes(value.profile as LocalBlenderAssetRequest["profile"])
  ) {
    throw new Error("Unsupported Blender asset profile.");
  }
  const request: LocalBlenderAssetRequest = { name: value.name, profile: value.profile as LocalBlenderAssetRequest["profile"] };
  if (value.style !== undefined) {
    if (
      typeof value.style !== "string" ||
      !BLENDER_ASSET_STYLES.includes(
        value.style as NonNullable<LocalBlenderAssetRequest["style"]>,
      )
    ) {
      throw new Error("Unsupported Blender asset style.");
    }
    request.style = value.style as LocalBlenderAssetRequest["style"];
  }
  const dimensions: Array<[keyof Pick<LocalBlenderAssetRequest, "width" | "height" | "depth">, number, number]> = [
    ["width", 4, 64],
    ["height", 4, 80],
    ["depth", 4, 64],
  ];
  for (const [key, minimum, maximum] of dimensions) {
    const dimension = value[key];
    if (dimension !== undefined) {
      if (typeof dimension !== "number" || !Number.isFinite(dimension) || dimension < minimum || dimension > maximum) {
        throw new Error(`${key} must be a finite number between ${minimum} and ${maximum}.`);
      }
      request[key] = dimension;
    }
  }
  if (value.floors !== undefined) {
    if (!Number.isInteger(value.floors) || (value.floors as number) < 1 || (value.floors as number) > 12) {
      throw new Error("floors must be an integer between 1 and 12.");
    }
    request.floors = value.floors as number;
  }
  if (value.seed !== undefined) {
    if (!Number.isInteger(value.seed) || (value.seed as number) < 0 || (value.seed as number) > 2_147_483_647) {
      throw new Error("seed must be an integer between 0 and 2147483647.");
    }
    request.seed = value.seed as number;
  }
  if (value.format !== undefined) {
    if (value.format !== "glb" && value.format !== "fbx" && value.format !== "both") {
      throw new Error("format must be glb, fbx, or both.");
    }
    request.format = value.format;
  }
  if (value.features !== undefined) {
    if (
      !Array.isArray(value.features) ||
      value.features.length > BLENDER_ASSET_FEATURES.length ||
      value.features.some(
        (feature) =>
          typeof feature !== "string" ||
          !BLENDER_ASSET_FEATURES.includes(feature as (typeof BLENDER_ASSET_FEATURES)[number]),
      ) ||
      new Set(value.features).size !== value.features.length
    ) {
      throw new Error("features must be a unique array of supported details.");
    }
    request.features = value.features as LocalBlenderAssetRequest["features"];
  }
  return request;
}

function isAssetSearchResult(value: unknown): value is RawAssetSearchResult {
  return isRecord(value);
}

function assetResultsFrom(data: unknown): RawAssetSearchResult[] {
  const candidates = Array.isArray(data)
    ? data
    : isRecord(data)
      ? ["results", "assets", "items", "data"]
          .map((key) => data[key])
          .find(Array.isArray) ?? []
      : [];
  return candidates.filter(isAssetSearchResult);
}

function assetSearchType(value: unknown): AssetSearchCategory | undefined {
  const supported: readonly AssetSearchCategory[] = [
    "Model",
    "MeshPart",
    "Decal",
    "Texture",
    "Audio",
    "Animation",
  ];
  return typeof value === "string"
    ? supported.find((category) => category.toLowerCase() === value.toLowerCase())
    : undefined;
}

function annotateAssetSearchResult(
  name: string,
  args: Record<string, unknown>,
  result: CallToolResult,
): CallToolResult {
  if (result.isError === true || !isToolName(name, "search_asset")) return result;

  const keyword = ["query", "keyword", "search_term"]
    .map((key) => args[key])
    .find((value): value is string => typeof value === "string" && value.trim().length > 0);
  if (!keyword) return result;

  const data: unknown = mcpData(result);
  const results = assetResultsFrom(data);
  if (results.length === 0) return result;

  const actualType = assetSearchType(args.asset_type ?? args.assetType);
  const query: AssetSearchQuery = {
    keyword,
    ...(actualType ? { assetType: actualType } : {}),
    freeOnly: args.free_only === true || args.freeOnly === true,
    keywords: keyword.split(/\s+/).filter(Boolean),
  };
  const ranked = rankAssetSearchResults(results, query, {
    freeOnly: query.freeOnly,
    ...(actualType ? { requiredType: actualType } : {}),
  });
  if (ranked.length === 0) return result;

  return CallToolResultSchema.parse({
    ...result,
    content: [
      ...result.content,
      {
        type: "text",
        text: [
          "BloxBot relevance ranking from Studio's returned search metadata (not a license or safety verification):",
          JSON.stringify(
            ranked.map(({ id, name, creator, assetType, priceRobux, free, score, reasons }) => ({
              id,
              name,
              creator,
              assetType,
              priceRobux,
              free,
              score,
              reasons,
            })),
            null,
            2,
          ),
        ].join("\n"),
      },
    ],
  });
}

function luauString(value: string): string {
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\u0000-\u001f\u007f]/g, (character) =>
      `\\${character.charCodeAt(0).toString().padStart(3, "0")}`,
    )}"`;
}

export async function startStudioMcpBroker(
  upstream: StudioMcpUpstream,
  localBlenderAssetTasks?: LocalBlenderAssetTasks,
  liveBlenderMcp?: LiveBlenderMcp,
  workflowFilePath?: string,
): Promise<BrokerResource> {
  process.stderr.write("[studio-mcp] broker starting\n");
  const workflowPlans = await loadBuildPlans(workflowFilePath);
  const toolExecutor = new RobloxToolExecutor({
    serverIdentity: "roblox-studio",
    serverGeneration: () => upstream.serverGeneration?.() ?? 0,
    listTools: () => upstream.listTools(),
    callUpstream: async (name, args, options) => {
      const safety = checkToolPermission(name, args);
      if (!safety.allowed) {
        return CallToolResultSchema.parse({
          isError: true,
          content: [{ type: "text", text: safety.reason ?? "This action requires explicit approval." }],
        });
      }
      return options === undefined
        ? upstream.callTool(name, args)
        : upstream.callTool(name, args, options);
    },
  });
  const scriptChanges = new Map<string, ScriptChangeSnapshot>();
  const performanceSnapshots = new Map<string, PerformanceSnapshot>();
  const pendingAssetApprovals = new Map<string, PendingAssetApproval>();
  const pendingScriptApprovals = new Map<string, PendingScriptChangeApproval>();
  const cloneBuildPlans = () =>
    new Map(
      [...workflowPlans].map(([key, plan]) => [
        key,
        {
          ...plan,
          tasks: plan.tasks.map((task) => ({ ...task })),
          requiredChecks: [...plan.requiredChecks],
          checkResults: plan.checkResults.map((result) => ({ ...result })),
        },
      ]),
    );
  const restoreBuildPlans = (snapshot: Map<string, BuildPlan>) => {
    workflowPlans.clear();
    for (const [key, plan] of snapshot) workflowPlans.set(key, plan);
  };
  let planPersistQueue: Promise<void> = Promise.resolve();
  const persistCurrentBuildPlans = () => {
    const snapshot = [...workflowPlans.values()].map((plan) => ({
      ...plan,
      tasks: plan.tasks.map((task) => ({ ...task })),
      requiredChecks: [...plan.requiredChecks],
      checkResults: plan.checkResults.map((result) => ({ ...result })),
    }));
    const pending = planPersistQueue
      .catch(() => undefined)
      .then(() => persistBuildPlans(workflowFilePath, snapshot));
    planPersistQueue = pending;
    return pending;
  };
  const invalidateBuildChecks = async (plan: BuildPlan) => {
    if (
      plan.checkResults.length === 0 &&
      plan.tasks.at(-1)?.status !== "completed"
    ) {
      return;
    }
    const previousPlans = cloneBuildPlans();
    plan.checkResults = [];
    const finalTask = plan.tasks.at(-1);
    if (finalTask?.status === "completed") finalTask.status = "in_progress";
    plan.updatedAt = Date.now();
    try {
      await persistCurrentBuildPlans();
    } catch (cause) {
      restoreBuildPlans(previousPlans);
      throw cause;
    }
  };
  const toolCalls = new Map<string, StudioToolCallRecord>();
  const TOOL_CALL_RETENTION_MS = 10 * 60 * 1000;
  const MAX_TOOL_CALLS = 100;
  const pruneToolCalls = () => {
    const cutoff = Date.now() - TOOL_CALL_RETENTION_MS;
    for (const [id, record] of toolCalls) {
      if (record.finishedAt !== null && record.finishedAt < cutoff) toolCalls.delete(id);
    }
    while (toolCalls.size > MAX_TOOL_CALLS) {
      let oldestId: string | undefined;
      let oldestStart = Number.POSITIVE_INFINITY;
      for (const record of toolCalls.values()) {
        if (record.finishedAt !== null && record.startedAt < oldestStart) {
          oldestId = record.id;
          oldestStart = record.startedAt;
        }
      }
      if (!oldestId) break;
      toolCalls.delete(oldestId);
    }
  };
  const trackToolCall = async (
    name: string,
    args: Record<string, unknown>,
    call: () => Promise<CallToolResult>,
  ): Promise<CallToolResult> => {
    const record: StudioToolCallRecord = {
      id: randomUUID(),
      name,
      startedAt: Date.now(),
      finishedAt: null,
      isError: null,
      error: null,
      studioId: getStudioId(args),
    };
    toolCalls.set(record.id, record);
    pruneToolCalls();
    try {
      const result = await call();
      record.finishedAt = Date.now();
      record.isError = result.isError === true;
      const error = result.isError === true ? errorTextFromResult(result) : null;
      record.error = error === null ? null : sanitizeLogOutput(error);
      return result;
    } catch (cause) {
      record.finishedAt = Date.now();
      record.isError = true;
      record.error = sanitizeLogOutput(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
  };
  const trackedCallTool = async (
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
    userApprovedExplorerEdit = false,
  ): Promise<CallToolResult> => {
    const callUpstream = (toolName: string, toolArgs: Record<string, unknown>) =>
      toolExecutor.callTool(toolName, toolArgs, options);
    const isMultiEdit = isToolName(name, "multi_edit");
    const isEditExecution =
      isToolName(name, "execute_luau") &&
      (args.datamodel_type === "Edit" || args.datamodelType === "Edit");
    if (isMultiEdit || (isEditExecution && !userApprovedExplorerEdit)) {
      return CallToolResultSchema.parse({
        isError: true,
        content: [
          {
            type: "text",
            text: "Studio script writes are blocked until a build plan is recorded and the change is approved in bloxbot_preview_script_change.",
          },
        ],
      });
    }
    if (isEditExecution && userApprovedExplorerEdit) {
      const studioId = getStudioId(args);
      const plan = studioId ? workflowPlans.get(studioId) : undefined;
      if (plan) {
        try {
          await invalidateBuildChecks(plan);
        } catch (cause) {
          return toolError(
            `The Explorer edit was blocked because previous check results could not be invalidated. ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      }
    }
    const path = isMultiEdit ? getScriptPath(args) : null;
    const studioId = path ? getStudioId(args) : null;
    let before: string | null = null;
    if (path && studioId) {
      try {
        before = textFromResult(await callUpstream("script_read", {
          studio_id: studioId,
          script_path: path,
        }));
      } catch {
        before = null;
      }
    }

    let assetReviewReceipt: Record<string, unknown> | null = null;
    const result = await trackToolCall(name, args, async () => {
      if (isToolName(name, "insert_asset")) {
        const studioId = getStudioId(args);
        const rawAssetId = args.asset_id ?? args.assetId ?? args.assetID ?? args.id;
        const assetId =
          typeof rawAssetId === "number" && Number.isSafeInteger(rawAssetId)
            ? String(rawAssetId)
            : rawAssetId;
        if (
          !studioId ||
          typeof assetId !== "string" ||
          !/^[1-9]\d{0,19}$/.test(assetId)
        ) {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: "Asset insertion was blocked: an exact Studio ID and numeric asset ID are required for explicit review.",
              },
            ],
          });
        }
        const plan = workflowPlans.get(studioId);
        if (!plan || plan.tasks.length === 0) {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: "Asset insertion was blocked until a Studio build plan is recorded.",
              },
            ],
          });
        }
        const activeTask = plan.tasks.find((task) => task.status === "in_progress");
        if (!activeTask) {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: "Asset insertion was blocked until the current build task is marked in progress.",
              },
            ],
          });
        }
        const key = `${studioId}\0${assetId}`;
        if (pendingAssetApprovals.has(key) || pendingAssetApprovals.size >= MAX_PENDING_ASSET_APPROVALS) {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: "Asset insertion was blocked because its review is already pending or the review queue is full.",
              },
            ],
          });
        }
        const approved = await new Promise<boolean>((resolve) => {
          let settled = false;
          let timer: ReturnType<typeof setTimeout> | null = null;
          let onAbort = () => {};
          const finish = (decision: boolean) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            options?.signal?.removeEventListener("abort", onAbort);
            pendingAssetApprovals.delete(key);
            resolve(decision);
          };
          onAbort = () => finish(false);
          pendingAssetApprovals.set(key, { finish });
          timer = setTimeout(() => finish(false), ASSET_APPROVAL_TIMEOUT_MS);
          options?.signal?.addEventListener("abort", onAbort, { once: true });
          if (options?.signal?.aborted) onAbort();
        });
        assetReviewReceipt = {
          type: "asset_insertion",
          studioId,
          assetId,
          decision: approved ? "approved" : "declined_or_expired",
          recordedAt: Date.now(),
        };
        if (!approved) {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: "Asset insertion was not approved before the review was declined, cancelled, or timed out.",
              },
            ],
          });
        }
        if (workflowPlans.get(studioId) !== plan) {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: "Asset insertion was blocked because the build plan changed during review.",
              },
            ],
          });
        }
        if (plan.tasks.find((task) => task.id === activeTask.id)?.status !== "in_progress") {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: "Asset insertion was blocked because its build task is no longer active.",
              },
            ],
          });
        }
        try {
          await invalidateBuildChecks(plan);
        } catch (cause) {
          return CallToolResultSchema.parse({
            isError: true,
            content: [
              {
                type: "text",
                text: `Asset insertion was blocked because prior check results could not be invalidated. ${cause instanceof Error ? cause.message : String(cause)}`,
              },
            ],
          });
        }
      }
      return toolExecutor.callTool(name, args, options);
    });
    const annotatedResult = annotateAssetSearchResult(name, args, result);
    if (assetReviewReceipt) {
      annotatedResult.content = [
        ...(annotatedResult.content ?? []),
        {
          type: "text",
          text: `BloxBot review receipt: ${JSON.stringify(assetReviewReceipt)}`,
        },
      ];
      annotatedResult._meta = {
        ...annotatedResult._meta,
        bloxbotReview: assetReviewReceipt,
      };
    }
    if (!isMultiEdit) return annotatedResult;

    const stepId = randomUUID();
    let after: string | null = null;
    if (!result.isError && path && studioId) {
      try {
        after = textFromResult(await callUpstream("script_read", {
          studio_id: studioId,
          script_path: path,
        }));
      } catch {
        after = null;
      }
    }
    const withinLimit =
      before !== null &&
      after !== null &&
      before.length <= MAX_TIMELINE_SOURCE_LENGTH &&
      after.length <= MAX_TIMELINE_SOURCE_LENGTH;
    const sourceChanged = withinLimit && before !== after;
    const rollbackAvailable = !result.isError && Boolean(path && studioId && sourceChanged);
    const reason = result.isError
      ? "The MCP edit did not complete successfully."
      : !path || !studioId
        ? "The edit did not identify a script path and Studio target."
        : !withinLimit
          ? "A verified before-and-after script snapshot was not available."
          : !sourceChanged
            ? "No script source change was detected."
          : undefined;
    const timeline = {
      id: stepId,
      action: "modified",
      path: path ?? "Unknown script",
      timestamp: Date.now(),
      rollbackAvailable,
      ...(reason ? { rollbackReason: reason } : {}),
    };
    if (rollbackAvailable && path && studioId && before !== null && after !== null) {
      scriptChanges.set(stepId, { id: stepId, studioId, path, before, after });
      while (scriptChanges.size > MAX_TIMELINE_SNAPSHOTS) {
        const oldestId = scriptChanges.keys().next().value;
        if (typeof oldestId !== "string") break;
        scriptChanges.delete(oldestId);
      }
    }
    return CallToolResultSchema.parse({
      ...annotatedResult,
      _meta: { ...annotatedResult._meta, bloxbotTimeline: timeline },
    });
  };

  const toolError = (
    message: string,
    metadata?: Record<string, unknown>,
  ): CallToolResult =>
    CallToolResultSchema.parse({
      isError: true,
      content: [
        {
          type: "text",
          text: metadata?.bloxbotReview
            ? `${message}\nReview receipt: ${JSON.stringify(metadata.bloxbotReview)}`
            : message,
        },
      ],
      ...(metadata ? { _meta: metadata } : {}),
    });
  const toolJson = (value: unknown, metadata?: Record<string, unknown>): CallToolResult =>
    CallToolResultSchema.parse({
      content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
      ...(metadata ? { _meta: metadata } : {}),
    });
  const callStagedScriptChange = async (
    args: Record<string, unknown>,
  ): Promise<CallToolResult> => {
    const studioId = getStudioId(args);
    const path = getScriptPath(args);
    const newSource = args.new_source;
    const scriptClass = args.script_class;
    const acceptedScriptClass =
      scriptClass === "Script" || scriptClass === "LocalScript" || scriptClass === "ModuleScript"
        ? scriptClass
        : null;
    const createNew = scriptClass !== undefined;
    const action = createNew ? "created" : "modified";
    const summary = typeof args.summary === "string" ? args.summary.slice(0, 500) : "";
    if (!studioId || !path || typeof newSource !== "string") {
      return toolError("A Studio ID, script path, and complete new source are required.");
    }
    if (
      createNew &&
      scriptClass !== "Script" &&
      scriptClass !== "LocalScript" &&
      scriptClass !== "ModuleScript"
    ) {
      return toolError("New scripts must use Script, LocalScript, or ModuleScript.");
    }
    if (newSource.length > MAX_SCRIPT_REVIEW_SOURCE_LENGTH) {
      return toolError("The proposed script source exceeds the 250,000-character review limit.");
    }
    const plan = workflowPlans.get(studioId);
    if (!plan || plan.tasks.length === 0) {
      return toolError("Script changes are blocked until bloxbot_record_build_plan records a plan.");
    }
    const activeTask = plan.tasks.find((task) => task.status === "in_progress");
    if (!activeTask) {
      return toolError("Script changes are blocked until the current build task is marked in progress.");
    }
    const toolList = await toolExecutor.listTools();
    const readTool = toolList.tools.find((tool) => isToolName(tool.name, "script_read"));
    const executeTool = toolList.tools.find((tool) => isToolName(tool.name, "execute_luau"));
    if (!readTool || !executeTool) {
      return toolError("Studio must advertise script_read and execute_luau to stage this change.");
    }
    const segments = path.replace(/^game\./, "").split(".");
    if (
      !segments.length ||
      segments.some(
        (segment) =>
          !segment.trim() ||
          segment === "." ||
          segment === ".." ||
          /[\r\n\u0000]/.test(segment),
      )
    ) {
      return toolError("The script path must be a safe dot-notation instance path.");
    }
    if (createNew && segments.length < 2) {
      return toolError("A new script path must include an existing parent and a script name.");
    }
    const readSource = async (): Promise<string | null> => {
      const result = await toolExecutor.callTool(readTool.name, {
        studio_id: studioId,
        script_path: path,
      });
      return textFromResult(result);
    };
    const inspectDestination = async (): Promise<string | null> => {
      const parentSegments = segments.slice(0, -1);
      const targetName = segments[segments.length - 1];
      if (!targetName) return null;
      const code = [
        "local parent = game",
        `for _, name in ipairs({${parentSegments.map(luauString).join(", ")}}) do`,
        "  local match = nil",
        "  for _, child in ipairs(parent:GetChildren()) do",
        '    if child.Name == name then if match then return "parent_ambiguous" end; match = child end',
        "  end",
        '  if not match then return "parent_missing" end',
        "  parent = match",
        "end",
        "local found = false",
        "for _, child in ipairs(parent:GetChildren()) do",
        `  if child.Name == ${luauString(targetName)} then if found then return "target_ambiguous" end; found = true end`,
        "end",
        'return found and "target_exists" or "target_missing"',
      ].join("\n");
      const result = await toolExecutor.callTool(executeTool.name, {
        studio_id: studioId,
        datamodel_type: "Edit",
        code,
      });
      return textFromResult(result);
    };
    const before = createNew ? "" : await readSource();
    if (before === null) return toolError("Studio could not read the target script source.");
    if (before.length > MAX_SCRIPT_REVIEW_SOURCE_LENGTH) {
      return toolError("The current script source exceeds the 250,000-character review limit.");
    }
    if (!createNew && before === newSource) {
      return toolError("The proposed source is identical to the current script.");
    }
    if (createNew) {
      const destination = await inspectDestination();
      if (destination !== "target_missing") {
        const reason =
          destination === "target_exists"
            ? "A Studio object already exists at the requested script path."
            : destination === "parent_missing"
              ? "The new script's parent path does not exist in Studio."
              : destination === "target_ambiguous" || destination === "parent_ambiguous"
                ? "The requested script path is ambiguous in Studio."
                : "Studio could not verify that the requested script path is available.";
        return toolError(reason);
      }
    }

    const reviewKey = `${studioId}\0${path}`;
    if (pendingScriptApprovals.has(reviewKey)) {
      return toolError("A review for this Studio script is already pending.");
    }
    if (pendingScriptApprovals.size >= MAX_PENDING_SCRIPT_REVIEWS) {
      return toolError("The script review queue is full. Resolve a pending review first.");
    }
    const review: PendingScriptReview = {
      id: randomUUID(),
      studioId,
      path,
      action,
      summary,
      diff: createNew
        ? newSource
            .split("\n")
            .map((line) => `+${line}`)
            .join("\n")
        : sourceDiff(before, newSource),
      before,
      after: newSource,
      createdAt: Date.now(),
    };
    const approved = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (decision: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingScriptApprovals.delete(reviewKey);
        resolve(decision);
      };
      const timer = setTimeout(() => finish(false), ASSET_APPROVAL_TIMEOUT_MS);
      pendingScriptApprovals.set(reviewKey, { review, finish });
    });
    const reviewReceipt = {
      type: "script_change",
      reviewId: review.id,
      studioId,
      path,
      decision: approved ? "approved" : "declined_or_expired",
      recordedAt: Date.now(),
    };
    const reviewMetadata = { bloxbotReview: reviewReceipt };
    if (!approved) {
      return toolError("The script change was declined or the review timed out.", reviewMetadata);
    }

    if (createNew) {
      const destination = await inspectDestination();
      if (destination !== "target_missing") {
        return toolError(
          "The script destination changed after review. No script was created; inspect the path and preview again.",
          reviewMetadata,
        );
      }
    } else {
      const current = await readSource();
      if (current !== before) {
        return toolError(
          "The script changed after review. No edit was applied; create a fresh preview.",
          reviewMetadata,
        );
      }
    }
    if (workflowPlans.get(studioId) !== plan) {
      return toolError(
        "The build plan changed during review. Refresh the plan and preview again.",
        reviewMetadata,
      );
    }
    if (plan.tasks.find((task) => task.id === activeTask.id)?.status !== "in_progress") {
      return toolError(
        "The build task changed during review. No script edit was applied; inspect the plan and preview again.",
        reviewMetadata,
      );
    }
    try {
      await invalidateBuildChecks(plan);
    } catch (cause) {
      return toolError(
        `Could not invalidate previous check results; no script edit was applied. ${cause instanceof Error ? cause.message : String(cause)}`,
        reviewMetadata,
      );
    }
    const pathExpression = `{${segments.map(luauString).join(", ")}}`;
    const code = createNew
      ? [
          "local parent = game",
          `for _, name in ipairs({${segments.slice(0, -1).map(luauString).join(", ")}}) do`,
          "  local match = nil",
          "  for _, child in ipairs(parent:GetChildren()) do",
          '    if child.Name == name then if match then error("Script parent path is ambiguous") end; match = child end',
          "  end",
          '  if not match then error("Script parent no longer exists") end',
          "  parent = match",
          "end",
          `local targetName = ${luauString(segments[segments.length - 1] ?? "")}`,
          "for _, child in ipairs(parent:GetChildren()) do",
          '  if child.Name == targetName then error("Script destination already exists") end',
          "end",
          `local target = Instance.new(${luauString(acceptedScriptClass ?? "Script")})`,
          "target.Name = targetName",
          `target.Source = ${luauString(newSource)}`,
          "target.Parent = parent",
          'return "Script created"',
        ].join("\n")
      : [
          "local target = game",
          `for _, name in ipairs(${pathExpression}) do`,
          "  local match = nil",
          "  for _, child in ipairs(target:GetChildren()) do",
          '    if child.Name == name then if match then error("Script path is ambiguous") end; match = child end',
          "  end",
          '  if not match then error("Script target no longer exists") end',
          "  target = match",
          "end",
          'if not target:IsA("LuaSourceContainer") then error("Target is no longer a script") end',
          `if target.Source ~= ${luauString(before)} then error("Script changed after review") end`,
          `target.Source = ${luauString(newSource)}`,
          'return "Script source updated"',
        ].join("\n");
    const applied = await toolExecutor.callTool(executeTool.name, {
      studio_id: studioId,
      datamodel_type: "Edit",
      code,
    });
    if (applied.isError) {
      return toolError(
        errorTextFromResult(applied) ?? "Studio rejected the approved script edit.",
        reviewMetadata,
      );
    }
    const verified = await readSource();
    if (verified !== newSource) {
      return toolError(
        "Studio did not confirm the approved source. The edit may need manual inspection.",
        reviewMetadata,
      );
    }
    const changeId = createNew ? null : randomUUID();
    if (changeId) {
      scriptChanges.set(changeId, { id: changeId, studioId, path, before, after: newSource });
      while (scriptChanges.size > MAX_TIMELINE_SNAPSHOTS) {
        const oldestId = scriptChanges.keys().next().value;
        if (typeof oldestId !== "string") break;
        scriptChanges.delete(oldestId);
      }
    }
    return toolJson(
      {
        status: createNew ? "created_and_verified" : "applied_and_verified",
        studioId,
        path,
        ...(changeId ? { rollbackId: changeId } : {}),
        rollbackAvailable: changeId !== null,
        verifiedSourceLength: newSource.length,
        requiredChecks: plan.requiredChecks,
        review: reviewReceipt,
        note: "Source equality was verified. Behavioral checks have not been run.",
      },
      {
        bloxbotTimeline: {
          ...(changeId ? { id: changeId } : {}),
          action,
          path,
          timestamp: Date.now(),
          rollbackAvailable: changeId !== null,
          ...(createNew
            ? { rollbackReason: "New script creation is not safely reversible from the timeline." }
            : {}),
        },
        ...reviewMetadata,
      },
    );
  };

  const callWorkflowPlanTool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> =>
    trackToolCall(name, args, async () => {
      try {
        if (name === RECORD_BUILD_PLAN_TOOL_NAME) {
          const parsed = validateBuildPlanInput(args);
          const plan: BuildPlan = { ...parsed, checkResults: [], updatedAt: Date.now() };
          const previousPlans = cloneBuildPlans();
          workflowPlans.set(plan.studioId, plan);
          while (workflowPlans.size > MAX_BUILD_PLANS) {
            const oldest = [...workflowPlans.values()].sort((a, b) => a.updatedAt - b.updatedAt)[0];
            if (!oldest) break;
            workflowPlans.delete(oldest.studioId);
          }
          try {
            await persistCurrentBuildPlans();
          } catch (cause) {
            restoreBuildPlans(previousPlans);
            throw cause;
          }
          return toolJson({ status: "recorded", projectKey: plan.projectKey, taskCount: plan.tasks.length });
        }
        const studioId = getStudioId(args);
        if (
          !studioId ||
          typeof args.task_id !== "string" ||
          (args.status !== "pending" && args.status !== "in_progress" && args.status !== "completed")
        ) {
          return toolError("Studio ID, task ID, and a valid task status are required.");
        }
        const plan = workflowPlans.get(studioId);
        const task = plan?.tasks.find((candidate) => candidate.id === args.task_id);
        if (!plan || !task) return toolError("The task is not part of a recorded build plan.");
        const taskIndex = plan.tasks.indexOf(task);
        if (
          args.status === "in_progress" &&
          plan.tasks.some((candidate, index) => index !== taskIndex && candidate.status === "in_progress")
        ) {
          return toolError("Only one build task can be in progress at a time.");
        }
        if (
          args.status !== "pending" &&
          plan.tasks.slice(0, taskIndex).some((previous) => previous.status !== "completed")
        ) {
          return toolError("Build tasks must be started and completed in the recorded plan order.");
        }
        if (
          (args.status === "pending" || args.status === "in_progress") &&
          plan.tasks
            .slice(taskIndex + 1)
            .some((next) => next.status !== "pending")
        ) {
          return toolError("An active or completed later task prevents changing this earlier task.");
        }
        if (
          args.status === "completed" &&
          taskIndex === plan.tasks.length - 1 &&
          plan.requiredChecks.some(
            (checkId) =>
              !plan.checkResults.some(
                (result) => result.checkId === checkId && result.status === "pass",
              ),
          )
        ) {
          return toolError(
            "The final build task is blocked until every required check has a recorded Pass result.",
          );
        }
        const previousPlans = cloneBuildPlans();
        const previousStatus = task.status;
        const previousUpdatedAt = plan.updatedAt;
        task.status = args.status;
        plan.updatedAt = Date.now();
        try {
          await persistCurrentBuildPlans();
        } catch (cause) {
          task.status = previousStatus;
          plan.updatedAt = previousUpdatedAt;
          restoreBuildPlans(previousPlans);
          throw cause;
        }
        return toolJson({ status: "updated", taskId: task.id, taskStatus: task.status });
      } catch (cause) {
        return toolError(cause instanceof Error ? cause.message : "Workflow plan update failed.");
      }
    });

  const callRunBuildCheckTool = async (
    args: Record<string, unknown>,
  ): Promise<CallToolResult> => {
    const studioId = getStudioId(args);
    const checkId = args.check_id;
    const requestedToolName = args.tool_name;
    const toolArguments = args.tool_arguments;
    if (
      !studioId ||
      typeof checkId !== "string" ||
      !checkId.trim() ||
      checkId.length > 256 ||
      typeof requestedToolName !== "string" ||
      !requestedToolName.trim() ||
      requestedToolName.length > 256 ||
      !isRecord(toolArguments) ||
      JSON.stringify(toolArguments).length > 500_000
    ) {
      return toolError("Studio ID, check ID, tool name, and tool arguments are required.");
    }
    const plan = workflowPlans.get(studioId);
    if (!plan || !plan.requiredChecks.includes(checkId)) {
      return toolError("The check ID is not part of this Studio build plan.");
    }
    const readOnlyTools = new Set([
      "get_studio_state",
      "get_console_output",
      "screen_capture",
      "script_read",
      "script_search",
      "script_grep",
      "search_game_tree",
      "inspect_instance",
    ]);
    let result: CallToolResult;
    let sourceToolName: string = requestedToolName;
    if (requestedToolName === LUAU_DIAGNOSTICS_TOOL_NAME) {
      if (
        (toolArguments.studio_id !== undefined && toolArguments.studio_id !== studioId) ||
        !Array.isArray(toolArguments.scripts) ||
        toolArguments.scripts.length < 1 ||
        toolArguments.scripts.length > 40
      ) {
        return toolError(
          "A Luau check must name 1 to 40 live script paths and target the recorded Studio.",
        );
      }
      let availableTools: Tool[] = [];
      let discoveryError: string | null = null;
      try {
        availableTools = await listStudioToolsForSession();
      } catch (cause) {
        discoveryError =
          cause instanceof Error ? cause.message : "Studio capability discovery failed.";
      }
      const readTool = availableTools.find((tool) => isToolName(tool.name, "script_read"));
      if (discoveryError || !readTool) {
        result = toolJson({
          status: "not_testable",
          note: discoveryError
            ? `Studio capability discovery failed; no scripts were read. ${discoveryError}`
            : "Studio does not advertise script_read; no live source was analyzed.",
        });
      } else {
        const liveScripts: Array<{ path: string; source: string }> = [];
        let readFailure: CallToolResult | null = null;
        for (const [index, entry] of toolArguments.scripts.entries()) {
          if (
            !isRecord(entry) ||
            typeof entry.path !== "string" ||
            !entry.path.trim() ||
            entry.path.length > 2048 ||
            /[\r\n]/.test(entry.path) ||
            entry.path.split(".").some((segment) => !segment || segment === "..")
          ) {
            readFailure = toolError(`scripts[${index}] must provide a safe live dot-notation path.`);
            break;
          }
          const readArgs = { studio_id: studioId, script_path: entry.path };
          let sourceResult: CallToolResult;
          try {
            sourceResult = await trackToolCall(readTool.name, readArgs, () =>
              toolExecutor.callTool(readTool.name, readArgs),
            );
          } catch (cause) {
            sourceResult = toolJson({
              status: "not_testable",
              note: `Could not read ${entry.path}: ${cause instanceof Error ? cause.message : String(cause)}`,
            });
          }
          const source = sourceResult.isError === true ? null : textFromResult(sourceResult);
          if (source === null) {
            readFailure = toolJson({
              status: "not_testable",
              note: `Studio did not return source for ${entry.path}; the Luau check was not run.`,
            });
            break;
          }
          liveScripts.push({ path: entry.path, source });
        }
        if (readFailure) {
          result = readFailure;
        } else {
          const analysisArguments: Record<string, unknown> = {
            ...toolArguments,
            scripts: liveScripts,
          };
          delete analysisArguments.studio_id;
          result = await trackToolCall(requestedToolName, analysisArguments, () =>
            analyzeLuauDiagnosticsTool(analysisArguments),
          );
        }
      }
    } else if (readOnlyTools.has(requestedToolName)) {
      if (toolArguments.studio_id !== studioId) {
        return toolError(
          "Build-check tool arguments must target the exact Studio saved in the plan.",
        );
      }
      let availableTools: Tool[];
      let discoveryError: string | null = null;
      try {
        availableTools = await listStudioToolsForSession();
      } catch (cause) {
        discoveryError =
          cause instanceof Error ? cause.message : "Studio capability discovery failed.";
        availableTools = [];
      }
      const tool = availableTools.find((candidate) =>
        isToolName(candidate.name, requestedToolName),
      );
      if (!tool) {
        result = toolJson({
          status: "not_testable",
          note: discoveryError
            ? `Studio capability discovery failed; no check was run. ${discoveryError}`
            : `Studio does not currently advertise ${requestedToolName}; no check was run.`,
        });
      } else {
        sourceToolName = tool.name;
        try {
          result = await trackToolCall(sourceToolName, toolArguments, () =>
            toolExecutor.callTool(sourceToolName, toolArguments),
          );
        } catch (cause) {
          result = toolJson({
            status: "not_testable",
            note: `The check tool could not complete. ${cause instanceof Error ? cause.message : String(cause)}`,
          });
        }
      }
    } else {
      result = toolJson({
        status: "not_testable",
        note: `${requestedToolName} is not an allowed build-check tool; no operation was run.`,
      });
    }

    const status =
      requestedToolName === LUAU_DIAGNOSTICS_TOOL_NAME
        ? classifyBuildCheckResult(requestedToolName, result)
        : "not_testable";
    const evidence = sanitizeLogOutput(textFromResult(result) ?? "").slice(0, 4_000);
    const checkResult: BuildCheckResult = {
      checkId,
      toolName: sourceToolName,
      status,
      evidence: evidence || "The tool returned no text evidence.",
      recordedAt: Date.now(),
    };
    const previousPlans = cloneBuildPlans();
    plan.checkResults = [
      ...plan.checkResults.filter((existing) => existing.checkId !== checkId),
      checkResult,
    ];
    if (status !== "pass") {
      const finalTask = plan.tasks.at(-1);
      if (finalTask?.status === "completed") finalTask.status = "in_progress";
    }
    plan.updatedAt = checkResult.recordedAt;
    try {
      await persistCurrentBuildPlans();
    } catch (cause) {
      restoreBuildPlans(previousPlans);
      return toolError(
        cause instanceof Error ? `Couldn't save build-check evidence: ${cause.message}` : "Couldn't save build-check evidence.",
      );
    }
    return toolJson({
      checkId,
      toolName: sourceToolName,
      status,
      evidence: checkResult.evidence,
      recordedAt: checkResult.recordedAt,
      note:
        status === "pass"
          ? "This check produced an explicit clean Luau analyzer result with Roblox types configured."
          : status === "fail"
            ? "The check produced an analyzer failure or diagnostics."
            : "No supported structured result established a Pass outcome.",
    });
  };
  const callLiveLuauImpactAnalysis = async (
    args: Record<string, unknown>,
  ): Promise<CallToolResult> => {
    const studioId = getStudioId(args);
    if (
      !studioId ||
      args.studio_id !== studioId ||
      !Array.isArray(args.scripts) ||
      args.scripts.length < 1 ||
      args.scripts.length > 40
    ) {
      return toolError("A Studio ID and 1 to 40 live script paths are required.");
    }

    let availableTools: Tool[];
    try {
      availableTools = await listStudioToolsForSession();
    } catch (cause) {
      return toolJson({
        status: "not_testable",
        note: `Studio capability discovery failed; no scripts were read. ${cause instanceof Error ? cause.message : String(cause)}`,
      });
    }
    const readTool = availableTools.find((tool) => isToolName(tool.name, "script_read"));
    if (!readTool) {
      return toolJson({
        status: "not_testable",
        note: "Studio does not advertise script_read; no live source was analyzed.",
      });
    }

    const liveScripts: Array<{ path: string; source: string }> = [];
    for (const [index, entry] of args.scripts.entries()) {
      if (
        !isRecord(entry) ||
        Object.keys(entry).some((key) => key !== "path") ||
        typeof entry.path !== "string" ||
        !entry.path.trim() ||
        entry.path.length > 2048 ||
        /[\r\n]/.test(entry.path) ||
        entry.path.split(".").some((segment) => !segment || segment === "..")
      ) {
        return toolError(`scripts[${index}] must provide only a safe live dot-notation path.`);
      }
      const readArgs = { studio_id: studioId, script_path: entry.path };
      let sourceResult: CallToolResult;
      try {
        sourceResult = await trackToolCall(readTool.name, readArgs, () =>
          toolExecutor.callTool(readTool.name, readArgs),
        );
      } catch (cause) {
        return toolJson({
          status: "not_testable",
          note: `Could not read ${entry.path}; analysis was not run. ${cause instanceof Error ? cause.message : String(cause)}`,
        });
      }
      const source = sourceResult.isError === true ? null : textFromResult(sourceResult);
      if (source === null) {
        return toolJson({
          status: "not_testable",
          note: `Studio did not return source for ${entry.path}; analysis was not run.`,
        });
      }
      liveScripts.push({ path: entry.path, source });
    }

    const analysisArgs: Record<string, unknown> = {
      scripts: liveScripts,
      ...(args.focus_paths === undefined ? {} : { focus_paths: args.focus_paths }),
    };
    return analyzeLuauImpactTool(analysisArgs);
  };

  const listStudioToolsForSession = async (): Promise<Tool[]> => {
    try {
      return [...(await toolExecutor.listTools()).tools];
    } catch (cause) {
      if (!localBlenderAssetTasks && !liveBlenderMcp) throw cause;
      return [];
    }
  };
  const listSessionTools = async (): Promise<Tool[]> => {
    const tools = (await listStudioToolsForSession()).filter(
      (tool) =>
        tool.name !== VISUAL_PRODUCTION_PLANNING_TOOL_NAME &&
        tool.name !== VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME &&
        tool.name !== VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME &&
        tool.name !== RECORD_BUILD_PLAN_TOOL_NAME &&
        tool.name !== UPDATE_BUILD_TASK_TOOL_NAME &&
        tool.name !== RUN_BUILD_CHECK_TOOL_NAME &&
        tool.name !== PREVIEW_SCRIPT_CHANGE_TOOL_NAME &&
        tool.name !== LUAU_IMPACT_ANALYSIS_TOOL_NAME &&
        tool.name !== LUAU_DIAGNOSTICS_TOOL_NAME,
    );
    const names = new Set(tools.map((tool) => tool.name));
    if (!names.has(VISUAL_SCENE_PLANNING_TOOL_NAME)) tools.push(visualScenePlanningTool);
    if (!names.has(VISUAL_PRODUCTION_PLANNING_TOOL_NAME)) tools.push(visualProductionPlanningTool);
    if (!names.has(VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME)) {
      tools.push(visualGameProductionWorkflowTool);
    }
    if (!names.has(ADVANCED_3D_MODELING_TOOL_NAME)) tools.push(advanced3DModelingTool);
    if (!names.has(MODEL_GEOMETRY_VALIDATION_TOOL_NAME)) tools.push(modelGeometryValidationTool);
    if (!names.has(ASSET_SCRIPT_INSPECTION_TOOL_NAME)) tools.push(assetScriptInspectionTool);
    if (!names.has(LUAU_IMPACT_ANALYSIS_TOOL_NAME)) tools.push(luauImpactAnalysisTool);
    if (!names.has(LUAU_DIAGNOSTICS_TOOL_NAME)) tools.push(luauDiagnosticsTool);
    if (!names.has(RECORD_BUILD_PLAN_TOOL_NAME)) tools.push(recordBuildPlanTool);
    if (!names.has(UPDATE_BUILD_TASK_TOOL_NAME)) tools.push(updateBuildTaskTool);
    if (!names.has(RUN_BUILD_CHECK_TOOL_NAME)) tools.push(runBuildCheckTool);
    if (!names.has(PREVIEW_SCRIPT_CHANGE_TOOL_NAME)) tools.push(previewScriptChangeTool);
    if (!names.has(VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME)) {
      tools.push(visualPerformanceAnalysisTool);
    }
    if (localBlenderAssetTasks) {
      if (!names.has(blenderAssetGenerationTool.name)) tools.push(blenderAssetGenerationTool);
      if (!names.has(blenderAssetTaskStatusTool.name)) tools.push(blenderAssetTaskStatusTool);
    }
    if (liveBlenderMcp) {
      for (const tool of [
        blenderMcpConnectTool,
        blenderMcpStatusTool,
        blenderMcpDisconnectTool,
      ]) {
        if (!names.has(tool.name)) tools.push(tool);
      }
      try {
        const blenderTools = await liveBlenderMcp.listTools();
        const knownNames = new Set(tools.map((tool) => tool.name));
        for (const tool of blenderTools) {
          if (!knownNames.has(tool.name)) tools.push(tool);
        }
      } catch (cause) {
        process.stderr.write(
          `[blender-mcp] tool discovery failed: ${sanitizeLogOutput(cause instanceof Error ? cause.message : String(cause))}\n`,
        );
      }
    }
    return tools;
  };
  const callLocalBlenderAssetTool = (
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> =>
    trackToolCall(name, args, async () => {
      try {
        if (!localBlenderAssetTasks) {
          throw new Error("The local Blender Asset Manager is not configured.");
        }
        let task: AssetTask;
        if (name === blenderAssetGenerationTool.name) {
          task = await localBlenderAssetTasks.submit(parseLocalBlenderAssetRequest(args));
        } else {
          if (!isRecord(args) || typeof args.task_id !== "string" || !BLENDER_ASSET_TASK_ID.test(args.task_id)) {
            throw new Error("task_id must be a valid BloxBot asset task ID.");
          }
          task = await localBlenderAssetTasks.get(args.task_id);
          if (task.kind !== "blender.asset") {
            throw new Error("The task ID does not refer to a Blender asset task.");
          }
        }
        return CallToolResultSchema.parse({
          content: [{ type: "text", text: JSON.stringify(task, null, 2) }],
        });
      } catch (cause) {
        return CallToolResultSchema.parse({
          isError: true,
          content: [{
            type: "text",
            text: sanitizeLogOutput(cause instanceof Error ? cause.message : String(cause)),
          }],
        });
      }
    });

  const callBlenderMcpControlTool = (
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> =>
    trackToolCall(name, args, async () => {
      try {
        if (!liveBlenderMcp) throw new Error("The live Blender MCP bridge is not configured.");
        let status: LiveBlenderStatus;
        if (name === blenderMcpConnectTool.name) {
          status = await liveBlenderMcp.connect();
        } else if (name === blenderMcpDisconnectTool.name) {
          status = await liveBlenderMcp.disconnect();
        } else {
          status = liveBlenderMcp.status();
        }
        return CallToolResultSchema.parse({
          content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
        });
      } catch (cause) {
        return CallToolResultSchema.parse({
          isError: true,
          content: [{
            type: "text",
            text: sanitizeLogOutput(cause instanceof Error ? cause.message : String(cause)),
          }],
        });
      }
    });
  const callLiveBlenderMcpTool = (
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> =>
    trackToolCall(name, args, async () => {
      if (!liveBlenderMcp || !name.startsWith(LIVE_BLENDER_TOOL_PREFIX)) {
        throw new Error("The live Blender MCP tool is unavailable.");
      }
      return liveBlenderMcp.callTool(name, args);
    });

  const sessions = new Map<
    string,
    { server: Server; transport: StreamableHTTPServerTransport }
  >();
  function makeSession() {
    const server = new Server(
      { name: "bloxbot-studio-broker", version: "1.0.0" },
      { capabilities: { tools: { listChanged: true } } },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      return { tools: await listSessionTools() };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      if (
        request.params.name === RECORD_BUILD_PLAN_TOOL_NAME ||
        request.params.name === UPDATE_BUILD_TASK_TOOL_NAME
      ) {
        return callWorkflowPlanTool(request.params.name, request.params.arguments ?? {});
      }
      if (request.params.name === RUN_BUILD_CHECK_TOOL_NAME) {
        const args = request.params.arguments ?? {};
        return trackToolCall(request.params.name, args, () => callRunBuildCheckTool(args));
      }
      if (request.params.name === PREVIEW_SCRIPT_CHANGE_TOOL_NAME) {
        const args = request.params.arguments ?? {};
        return trackToolCall(request.params.name, args, () => callStagedScriptChange(args));
      }
      if (
        request.params.name === blenderAssetGenerationTool.name ||
        request.params.name === blenderAssetTaskStatusTool.name
      ) {
        return callLocalBlenderAssetTool(
          request.params.name,
          request.params.arguments ?? {},
        );
      }
      if (
        request.params.name === blenderMcpConnectTool.name ||
        request.params.name === blenderMcpStatusTool.name ||
        request.params.name === blenderMcpDisconnectTool.name
      ) {
        return callBlenderMcpControlTool(
          request.params.name,
          request.params.arguments ?? {},
        );
      }
      if (request.params.name.startsWith(LIVE_BLENDER_TOOL_PREFIX)) {
        return callLiveBlenderMcpTool(
          request.params.name,
          request.params.arguments ?? {},
        );
      }
      if (request.params.name === VISUAL_SCENE_PLANNING_TOOL_NAME) {
        const tools = await listStudioToolsForSession();
        if (tools.some((tool) => tool.name === VISUAL_SCENE_PLANNING_TOOL_NAME)) {
          return trackedCallTool(request.params.name, request.params.arguments ?? {});
        }
        return planVisualScene(request.params.arguments ?? {}, tools);
      }
      if (request.params.name === VISUAL_PRODUCTION_PLANNING_TOOL_NAME) {
        return planVisualProduction(request.params.arguments ?? {}, await listSessionTools());
      }
      if (request.params.name === VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME) {
        return planVisualGameProduction(request.params.arguments ?? {}, await listSessionTools());
      }
      if (request.params.name === ADVANCED_3D_MODELING_TOOL_NAME) {
        return planAdvanced3DModelTool(request.params.arguments ?? {}, await listSessionTools());
      }
      if (request.params.name === MODEL_GEOMETRY_VALIDATION_TOOL_NAME) {
        return validateModelGeometryTool(request.params.arguments ?? {});
      }
      if (request.params.name === ASSET_SCRIPT_INSPECTION_TOOL_NAME) {
        return inspectAssetScriptsTool(request.params.arguments ?? {});
      }
      if (request.params.name === LUAU_IMPACT_ANALYSIS_TOOL_NAME) {
        const args = request.params.arguments ?? {};
        return trackToolCall(request.params.name, args, () => callLiveLuauImpactAnalysis(args));
      }
      if (request.params.name === LUAU_DIAGNOSTICS_TOOL_NAME) {
        return analyzeLuauDiagnosticsTool(request.params.arguments ?? {});
      }
      if (request.params.name === VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME) {
        const args = request.params.arguments ?? {};
        const tools = await listStudioToolsForSession();
        const studioId = typeof args.studio_id === "string" ? args.studio_id : "";
        const scopePath = typeof args.scope_path === "string" ? args.scope_path : "Workspace";
        const snapshotKey = `${studioId}\0${scopePath}`;
        return trackToolCall(request.params.name, args, async () => {
          const result = await analyzeVisualPerformance(
            args,
            tools,
            (toolName, toolArgs) => toolExecutor.callTool(toolName, toolArgs),
            performanceSnapshots.get(snapshotKey),
          );
          const snapshot = performanceSnapshotFromResult(studioId, result);
          if (snapshot) {
            performanceSnapshots.set(snapshotKey, snapshot);
            while (performanceSnapshots.size > 100) {
              const oldestKey = performanceSnapshots.keys().next().value;
              if (typeof oldestKey !== "string") break;
              performanceSnapshots.delete(oldestKey);
            }
          }
          return result;
        });
      }
      const result = await trackedCallTool(request.params.name, request.params.arguments ?? {});
      if (result.isError !== true) return result;
      const message = result.content
        .filter((part): part is Extract<(typeof result.content)[number], { type: "text" }> => part.type === "text")
        .map((part) => part.text)
        .join("\\n");
      return CallToolResultSchema.parse({
        ...result,
        _meta: { ...result._meta, bloxbotToolError: message },
      });
    });
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (sessionId): void => {
        sessions.set(sessionId, { server, transport });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    return { server, transport };
  }

  upstream.onToolsChanged(() => {
    toolExecutor.invalidate();
    for (const { server } of sessions.values()) void server.sendToolListChanged();
  });
  liveBlenderMcp?.onToolsChanged(() => {
    for (const { server } of sessions.values()) void server.sendToolListChanged();
  });

  const httpServer = createServer(async (req, res) => {
    try {
      if (req.url !== "/mcp") return reject(res, 404, "Not found");
      const sessionId = req.headers["mcp-session-id"];
      let session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
      let body: unknown;
      if (req.method === "POST") body = await readJson(req);

      if (!session && req.method === "POST" && isInitializeRequest(body)) {
        try {
          await upstream.ready?.();
        } catch {
          if (!localBlenderAssetTasks && !liveBlenderMcp) {
            return reject(res, 503, "Roblox Studio MCP is not available");
          }
        }
        session = makeSession();
        await session.server.connect(session.transport);
      }
      if (!session) return reject(res, 400, "A valid MCP session is required");
      await session.transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) reject(res, 500, "MCP broker request failed");
    }
  });

  await new Promise<void>((resolve, rejectListen) => {
    httpServer.once("error", rejectListen);
    httpServer.listen(0, LOOPBACK, () => resolve());
  });
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("Broker did not bind a TCP port");

  process.stderr.write(`[studio-mcp] broker listening on ${LOOPBACK}:${address.port}\n`);
  return {
    info: { url: `http://${LOOPBACK}:${address.port}/mcp` },
    callTool: (name, args, options) =>
      Effect.tryPromise({
        try: () => trackedCallTool(name, args, options),
        catch: (cause) => new StudioMcpBrokerError({ message: "Studio MCP call failed", cause }),
      }),
    rollbackScriptChange: (studioId, changeId) =>
      Effect.tryPromise({
        try: async () => {
          const change = scriptChanges.get(changeId);
          if (!change || change.studioId !== studioId) {
            throw new Error("This script change is no longer available for rollback.");
          }
          const availableTools = await toolExecutor.listTools();
          if (
            !availableTools.tools.some((tool) => tool.name === "execute_luau") ||
            !availableTools.tools.some((tool) => tool.name === "script_read")
          ) {
            throw new Error("Studio no longer advertises the tools required to roll back this script.");
          }
          const pathSegments = change.path
            .replace(/^game[./]/, "")
            .split(/[./]/)
            .filter(Boolean);
          if (
            pathSegments.length === 0 ||
            pathSegments.some((segment) => segment === "." || segment === ".." || /[\r\n]/.test(segment))
          ) {
            throw new Error("The recorded script path is not safe to roll back.");
          }
          const pathExpression = `{${pathSegments.map(luauString).join(", ")}}`;
          const sourceExpression = luauString(change.before);
          const expectedExpression = luauString(change.after);
          const plan = workflowPlans.get(studioId);
          if (plan) await invalidateBuildChecks(plan);
          const script = [
            "local target = game",
            `for _, name in ipairs(${pathExpression}) do`,
            "  local match = nil",
            "  for _, child in ipairs(target:GetChildren()) do",
            '    if child.Name == name then if match then error("Rollback path is ambiguous") end; match = child end',
            "  end",
            '  if not match then error("Rollback target no longer exists") end',
            "  target = match",
            "end",
            'if not target or not target:IsA("LuaSourceContainer") then error("Rollback target is no longer a script") end',
            `if target.Source ~= ${expectedExpression} then error("Script changed since this timeline step; rollback was not applied") end`,
            `target.Source = ${sourceExpression}`,
            'return "Rollback applied"',
          ].join("\n");
          const result = await upstream.callTool("execute_luau", {
            studio_id: studioId,
            datamodel_type: "Edit",
            code: script,
          });
          if (result.isError) {
            throw new Error(errorTextFromResult(result) ?? "Studio rejected the rollback.");
          }
          const verification = textFromResult(await upstream.callTool("script_read", {
            studio_id: studioId,
            script_path: change.path,
          }));
          if (verification !== change.before) {
            throw new Error("Studio did not confirm the original script source after rollback.");
          }
          scriptChanges.delete(changeId);
        },
        catch: (cause) =>
          new StudioMcpBrokerError({
            message: cause instanceof Error ? cause.message : "Studio script rollback failed",
            cause,
          }),
      }),
    editExplorerObject: (studioId, edit) =>
      Effect.tryPromise({
        try: () =>
          applyExplorerObjectEdit(
            (name, args, options) => trackedCallTool(name, args, options, true),
            studioId,
            edit,
          ),
        catch: (cause) =>
          new StudioMcpBrokerError({
            message: cause instanceof Error ? cause.message : "The Explorer edit failed.",
            cause,
          }),
      }),
    rollbackExplorerObject: (studioId, edit, snapshot) =>
      Effect.tryPromise({
        try: () =>
          applyExplorerObjectRollback(
            (name, args, options) => trackedCallTool(name, args, options, true),
            studioId,
            edit,
            snapshot,
          ),
        catch: (cause) =>
          new StudioMcpBrokerError({
            message: cause instanceof Error ? cause.message : "The Explorer rollback failed.",
            cause,
          }),
      }),
    decideAssetInsertion: (studioId, assetId, approved) =>
      Effect.sync(() => {
        const approval = pendingAssetApprovals.get(`${studioId}\0${assetId}`);
        if (!approval) return false;
        approval.finish(approved);
        return true;
      }),
    listPendingScriptReviews: (studioId) =>
      Effect.sync(() =>
        [...pendingScriptApprovals.values()]
          .map(({ review }) => review)
          .filter((review) => review.studioId === studioId)
          .sort((a, b) => a.createdAt - b.createdAt),
      ),
    decideScriptChangeReview: (studioId, reviewId, approved) =>
      Effect.sync(() => {
        const approval = [...pendingScriptApprovals.values()].find(
          ({ review }) => review.studioId === studioId && review.id === reviewId,
        );
        if (!approval) return false;
        approval.finish(approved);
        return true;
      }),
    getBuildPlan: (studioId) => Effect.sync(() => workflowPlans.get(studioId) ?? null),
    status: Effect.sync(() => upstream.status?.() ?? { state: "connected" }),
    serverGeneration: Effect.sync(
      () => upstream.serverGeneration?.() ?? 0,
    ),
    listTools: Effect.tryPromise({
      try: () => toolExecutor.listTools(),
      catch: (cause) =>
        new StudioMcpBrokerError({ message: "Failed to list Studio MCP tools", cause }),
    }),
    toolActivity: Effect.sync(() =>
      [...toolCalls.values()].sort((a, b) => b.startedAt - a.startedAt),
    ),
    close: async () => {
      await planPersistQueue;
      scriptChanges.clear();
      performanceSnapshots.clear();
      for (const approval of pendingAssetApprovals.values()) approval.finish(false);
      pendingAssetApprovals.clear();
      for (const approval of pendingScriptApprovals.values()) approval.finish(false);
      pendingScriptApprovals.clear();
      toolCalls.clear();
      for (const { server } of sessions.values()) await server.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await liveBlenderMcp?.close();
      await upstream.close();
    },
  };
}

export interface StudioMcpBrokerOptions {
  workspace: string;
  workflowFilePath?: string;
  platform?: NodeJS.Platform;
  localAppData?: string;
  comSpec?: string;
  systemRoot?: string;
  /** Called once when the startup attempts fail for a reason worth reporting. */
  onStartFailure?: (error: StudioMcpBrokerError) => void;
  startSchedule?: Schedule.Schedule<unknown, StudioMcpStartFailure>;
  /** Replaces the file system and registry reads used to find the helper, for tests. */
  helperProbe?: StudioMcpHelperProbe;
  localBlenderAssetTasks?: LocalBlenderAssetTasks;
  liveBlenderMcp?: LiveBlenderMcp;
}

export function makeStudioMcpBrokerLayer(options: StudioMcpBrokerOptions) {
  const platform = options.platform ?? process.platform;
  const environment = {
    localAppData: options.localAppData,
    comSpec: options.comSpec,
    systemRoot: options.systemRoot,
  };
  return Layer.scoped(
    StudioMcpBroker,
    Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: () => mkdir(options.workspace, { recursive: true }),
        catch: (cause) =>
          new StudioMcpBrokerError({ message: "Failed to create the BloxBot workspace", cause }),
      });
      // Found again on every attempt, so a Studio update between attempts is picked up.
      const connection = new StudioMcpConnection(async () =>
        SdkStudioMcpUpstream.connect(
          await resolveStudioMcpHelper(platform, environment, options.helperProbe),
          options.workspace,
        ),
      );
      // The broker starts without Studio so the rest of the app works while Studio is set up.
      const broker = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            startStudioMcpBroker(
              connection,
              options.localBlenderAssetTasks,
              options.liveBlenderMcp,
              options.workflowFilePath,
            ),
          catch: (cause) =>
            new StudioMcpBrokerError({ message: "Failed to start Studio MCP broker", cause }),
        }),
        (resource) => Effect.promise(() => resource.close()),
      );
      yield* runStudioMcpStartup(connection, {
        schedule: options.startSchedule,
        onFailure: options.onStartFailure,
      }).pipe(Effect.forkScoped);
      return broker;
    }),
  );
}
