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
import { access, mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Context, Data, Effect, Layer, Schedule } from "effect";

import { checkToolPermission } from "../visual-engine/mcp/RobloxPermissions";
import { RobloxToolExecutor } from "../visual-engine/mcp/RobloxToolExecutor";
import type { StudioMcpStatus } from "../../src/types/desktop";
import {
  resolveStudioMcpHelper,
  type StudioMcpHelper,
  type StudioMcpHelperProbe,
} from "../studioMcpHelper";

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
  close(): Promise<void>;
  listTools(): Promise<{ tools: Tool[] }>;
  onToolsChanged(listener: () => void): void;
  /** Called when the upstream connection closes on its own. */
  onClose?(listener: () => void): void;
  /** Resolves once the upstream can serve requests. The broker refuses new sessions until then. */
  ready?(): Promise<unknown>;
  status?(): StudioMcpStatus;
}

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
      const message = chunk.toString().trimEnd();
      if (!message) return;
      process.stderr.write(`[studio-mcp] ${message}\n`);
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
  const trimmed = stderr.trim().replace(/\s+/g, " ");
  if (trimmed) details.push(`stderr: ${trimmed}`);
  const message = cause instanceof Error ? cause.message : String(cause);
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

interface ScriptChangeSnapshot {
  id: string;
  studioId: string;
  path: string;
  before: string;
  after: string;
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
): Promise<BrokerResource> {
  process.stderr.write("[studio-mcp] broker starting\n");
  const toolExecutor = new RobloxToolExecutor({
    serverIdentity: "roblox-studio",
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
      record.error = result.isError === true ? errorTextFromResult(result) : null;
      return result;
    } catch (cause) {
      record.finishedAt = Date.now();
      record.isError = true;
      record.error = cause instanceof Error ? cause.message : String(cause);
      throw cause;
    }
  };
  const trackedCallTool = async (
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult> => {
    const callUpstream = (toolName: string, toolArgs: Record<string, unknown>) =>
      toolExecutor.callTool(toolName, toolArgs, options);
    const isMultiEdit = isToolName(name, "multi_edit");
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

    const result = await trackToolCall(name, args, () =>
      toolExecutor.callTool(name, args, options),
    );
    if (!isMultiEdit) return result;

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
      ...result,
      _meta: { ...result._meta, bloxbotTimeline: timeline },
    });
  };

  const sessions = new Map<
    string,
    { server: Server; transport: StreamableHTTPServerTransport }
  >();
  function makeSession() {
    const server = new Server(
      { name: "bloxbot-studio-broker", version: "1.0.0" },
      { capabilities: { tools: { listChanged: true } } },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => toolExecutor.listTools());
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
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
          return reject(res, 503, "Roblox Studio MCP is not available");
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
    status: Effect.sync(() => upstream.status?.() ?? { state: "connected" }),
    serverGeneration: Effect.sync(
      () => upstream instanceof StudioMcpConnection ? upstream.sessionGeneration() : 0,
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
      scriptChanges.clear();
      toolCalls.clear();
      for (const { server } of sessions.values()) await server.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await upstream.close();
    },
  };
}

export interface StudioMcpBrokerOptions {
  workspace: string;
  platform?: NodeJS.Platform;
  localAppData?: string;
  comSpec?: string;
  systemRoot?: string;
  /** Called once when the startup attempts fail for a reason worth reporting. */
  onStartFailure?: (error: StudioMcpBrokerError) => void;
  startSchedule?: Schedule.Schedule<unknown, StudioMcpStartFailure>;
  /** Replaces the file system and registry reads used to find the helper, for tests. */
  helperProbe?: StudioMcpHelperProbe;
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
          try: () => startStudioMcpBroker(connection),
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
