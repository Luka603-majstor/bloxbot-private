import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import type {
  AssetManagerStatus,
  AssetManagerSystem,
  StudioMcpStatus,
} from "../src/types/desktop";
import type {
  VisualCategorySummary,
  VisualEngineReport,
  VisualGenerationJob,
  VisualToolCapability,
  VisualToolCategory,
  VisualToolStatus,
} from "../src/types/visualEngine";
import type { StudioToolCallRecord } from "./services/StudioMcpBroker";
import { STUDIO_MCP_SERVER_NAME } from "../src/lib/studioMcp";
import {
  KNOWN_STUDIO_TOOLS,
  categorizeToolName,
  parseToolInputSchema,
} from "./visual-engine/mcp/RobloxToolSchemas";
import { isPermissionError } from "./visual-engine/mcp/RobloxPermissions";
import { discoverStudioTargets } from "./studioQueries";

/**
 * Visual Intelligence capability discovery.
 *
 * Everything here is built from what the running Studio MCP server actually
 * advertises through tools/list. The catalog below only supplies categories and
 * fallback status for documented tools the server didn't list — it never marks
 * a tool usable on its own.
 */

export const VISUAL_TOOL_CATEGORIES: readonly {
  id: VisualToolCategory;
  label: string;
}[] = [
  { id: "core", label: "Core development" },
  { id: "studio", label: "Studio & playtesting" },
  { id: "assets", label: "Asset discovery" },
  { id: "generation3d", label: "3D generation" },
  { id: "character", label: "Character generation" },
  { id: "documentation", label: "Documentation & skills" },
  { id: "open_cloud", label: "Open Cloud" },
  { id: "other", label: "Other tools" },
];

/** Compatibility exports retained for existing report consumers and tests. */
export { KNOWN_STUDIO_TOOLS, categorizeToolName };

function isUsable(status: VisualToolStatus): boolean {
  return status === "available" || status === "generation_running";
}

interface SchemaInfo {
  state: VisualToolCapability["schemaState"];
  requiredArgs: string[];
  optionalArgs: string[];
}

/** Reads required/optional argument names from the shared MCP schema parser. */
function readInputSchema(inputSchema: unknown): SchemaInfo {
  const parsed = parseToolInputSchema(inputSchema);
  return {
    state: parsed.state,
    requiredArgs: parsed.requiredArgs,
    optionalArgs: parsed.optionalArgs,
  };
}

function latestRecord(
  activity: readonly StudioToolCallRecord[],
  toolName: string,
): StudioToolCallRecord | undefined {
  return activity.find((record) => record.name === toolName);
}

const GENERATION_CATEGORIES: ReadonlySet<VisualToolCategory> = new Set([
  "generation3d",
  "character",
]);

/** Dynamic per-server schema cache, invalidated when its connection generation changes. */
export class RobloxToolRegistry {
  private readonly toolsByServer = new Map<string, { generation: number; tools: Tool[] }>();

  refresh(serverIdentity: string, tools: Tool[], generation: number): void {
    this.toolsByServer.set(serverIdentity, {
      generation,
      tools: tools.map((tool) => ({ ...tool })),
    });
  }

  invalidate(serverIdentity: string): void {
    this.toolsByServer.delete(serverIdentity);
  }

  get(serverIdentity: string, generation: number): readonly Tool[] | undefined {
    const entry = this.toolsByServer.get(serverIdentity);
    return entry?.generation === generation ? entry.tools : undefined;
  }
}

export const visualEngineCapabilities = new RobloxToolRegistry();
export const ROBLOX_STUDIO_MCP_SERVER_IDENTITY = STUDIO_MCP_SERVER_NAME;

const JOB_RETENTION_MS = 10 * 60 * 1000;
const MAX_JOBS = 20;

export interface VisualEngineDeps {
  listTools(): Promise<{ tools: Tool[] }>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult>;
  toolActivity(): Promise<readonly StudioToolCallRecord[]>;
  mcpStatus(): Promise<StudioMcpStatus>;
  /** Unique for each connected helper session; prevents stale schema reuse after reconnect. */
  serverGeneration?(): number;
  assetManagerStatus(): Promise<AssetManagerStatus>;
  /** Null when the Asset Manager service isn't running or doesn't answer. */
  assetSystem(): Promise<AssetManagerSystem | null>;
  now?(): number;
}

/**
 * Builds the full capability report. Every source fails soft: a dead Studio
 * connection or stopped Asset Manager produces statuses, not a thrown report.
 */
export async function collectVisualEngineReport(
  deps: VisualEngineDeps,
): Promise<VisualEngineReport> {
  const now = deps.now ?? Date.now;

  const [connection, toolsResult, studiosResult, activity, assetStatus, assetSystem] =
    await Promise.all([
      deps.mcpStatus().catch((): StudioMcpStatus => ({ state: "unavailable" })),
      deps.listTools().then(
        (result) => {
          visualEngineCapabilities.refresh(
            ROBLOX_STUDIO_MCP_SERVER_IDENTITY,
            result.tools,
            deps.serverGeneration?.() ?? 0,
          );
          return { ok: true as const, tools: result.tools };
        },
        (cause: unknown) => {
          visualEngineCapabilities.invalidate(ROBLOX_STUDIO_MCP_SERVER_IDENTITY);
          return {
            ok: false as const,
            error: cause instanceof Error ? cause.message : String(cause),
          };
        },
      ),
      discoverStudioTargets(deps.callTool).then(
        (discovery) => ({ ok: true as const, targets: discovery.targets }),
        (cause: unknown) => ({
          ok: false as const,
          error: cause instanceof Error ? cause.message : String(cause),
        }),
      ),
      deps.toolActivity().catch(() => [] as readonly StudioToolCallRecord[]),
      deps.assetManagerStatus().catch(
        (): AssetManagerStatus => ({
          state: "unavailable",
          message: "The Asset Manager status is unavailable.",
          pythonAvailable: false,
        }),
      ),
      deps.assetSystem().catch(() => null),
    ]);

  const tools: VisualToolCapability[] = [];
  const discoveredNames = new Set<string>();

  if (toolsResult.ok) {
    for (const tool of toolsResult.tools) {
      discoveredNames.add(tool.name);
      const category = categorizeToolName(tool.name);
      const schema = readInputSchema(tool.inputSchema);
      const record = latestRecord(activity, tool.name);
      const running = record !== undefined && record.finishedAt === null;
      let status: VisualToolStatus = "available";
      if (running && GENERATION_CATEGORIES.has(category)) {
        status = "generation_running";
      } else if (record?.error && isPermissionError(record.error)) {
        status = "requires_permission";
      }
      tools.push({
        name: tool.name,
        description:
          typeof tool.description === "string" ? tool.description : KNOWN_STUDIO_TOOLS[tool.name]?.description ?? "",
        serverIdentity: ROBLOX_STUDIO_MCP_SERVER_IDENTITY,
        inputSchema: schema.state === "missing" ? null : tool.inputSchema,
        category,
        status,
        discovered: true,
        schemaState: schema.state,
        requiredArgs: schema.requiredArgs,
        optionalArgs: schema.optionalArgs,
        lastError: record?.error ?? null,
      });
    }
  }

  // Catalog tools Studio didn't advertise are reported as missing — never as usable.
  // Without a successful tools/list there's no way to tell supported from
  // unsupported, so they carry the connection's problem instead.
  const missingStatus: VisualToolStatus = toolsResult.ok
    ? "unsupported"
    : connection.state === "not_installed"
      ? "unavailable"
      : "connection_error";
  for (const [name, known] of Object.entries(KNOWN_STUDIO_TOOLS)) {
    if (discoveredNames.has(name)) continue;
    tools.push({
      name,
      description: known.description,
      serverIdentity: ROBLOX_STUDIO_MCP_SERVER_IDENTITY,
      inputSchema: null,
      category: known.category,
      status: missingStatus,
      discovered: false,
      schemaState: "missing",
      requiredArgs: [],
      optionalArgs: [],
      lastError: null,
    });
  }

  const order = new Map(VISUAL_TOOL_CATEGORIES.map((category, index) => [category.id, index]));
  tools.sort(
    (a, b) =>
      (order.get(a.category) ?? order.size) - (order.get(b.category) ?? order.size) ||
      a.name.localeCompare(b.name),
  );

  const categories: VisualCategorySummary[] = VISUAL_TOOL_CATEGORIES.map((category) => {
    const members = tools.filter((tool) => tool.category === category.id);
    return {
      id: category.id,
      label: category.label,
      total: members.length,
      usable: members.filter((tool) => isUsable(tool.status)).length,
    };
  }).filter((summary) => summary.total > 0);

  const cutoff = now() - JOB_RETENTION_MS;
  const generationJobs: VisualGenerationJob[] = activity
    .filter((record) => {
      const category = categorizeToolName(record.name);
      if (!GENERATION_CATEGORIES.has(category)) return false;
      if (record.name === "wait_job_finished") return false;
      if (record.finishedAt === null) return true;
      return record.finishedAt >= cutoff;
    })
    .sort((a, b) => {
      const aRunning = a.finishedAt === null ? 0 : 1;
      const bRunning = b.finishedAt === null ? 0 : 1;
      return aRunning - bRunning || b.startedAt - a.startedAt;
    })
    .slice(0, MAX_JOBS)
    .map((record) => ({
      id: record.id,
      tool: record.name,
      category: categorizeToolName(record.name),
      status: record.finishedAt === null ? "running" : record.isError ? "failed" : "completed",
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      studioId: record.studioId,
      error: record.error,
    }));

  const blender = assetSystem?.blender ?? {
    available: false,
    version: null,
    reason:
      assetStatus.state === "running"
        ? "Blender availability could not be read from the Asset Manager."
        : "The Asset Manager is not running.",
  };

  return {
    studioMcp: connection.state,
    studios: studiosResult.ok ? studiosResult.targets : [],
    studiosError: studiosResult.ok ? null : studiosResult.error,
    toolsError: toolsResult.ok ? null : toolsResult.error,
    tools,
    categories,
    generationJobs,
    services: {
      assetManager: assetStatus.state,
      blender: {
        available: blender.available,
        version: blender.version ?? null,
        reason: blender.reason ?? null,
      },
      animationWorkflow: assetStatus.state === "running",
    },
    discoveredAt: now(),
  };
}

export {
  parseToolInputSchema,
  validateToolArguments,
  validateInputSchemaArguments,
  type DiscoveredToolItem,
  type ArgumentValidationResult,
  type ToolContextRequirements,
  type KnownToolDefinition,
} from "./visual-engine/mcp/RobloxToolSchemas";

export {
  CAPABILITY_STATUS,
  PERMISSION_ERROR_PATTERN,
  checkToolPermission,
  isPermissionError,
  sanitizeLogOutput,
  sanitizeArgumentsForLogging,
  sanitizeGameContentForPrompt,
  type PermissionCheckResult,
} from "./visual-engine/mcp/RobloxPermissions";

export {
  getToolFallbackAdvice,
  type FallbackAdvice,
  type ServiceContext,
} from "./visual-engine/mcp/RobloxToolFallbacks";

export {
  RobloxStudioSessionManager,
  type StudioSessionRecord,
} from "./visual-engine/mcp/RobloxStudioSessionManager";

export {
  RobloxStudioDiscovery,
  type RobloxStudioDiscoveryOptions,
  type DiscoveryResult,
} from "./visual-engine/mcp/RobloxStudioDiscovery";

export {
  RobloxToolExecutor,
  categoryForTool,
  type RobloxToolExecutorOptions,
} from "./visual-engine/mcp/RobloxToolExecutor";

export {
  RobloxCapabilityRegistry,
} from "./visual-engine/mcp/RobloxToolRegistry";

export {
  McpCapabilityManager,
  type McpCapabilityManagerDeps,
} from "./visual-engine/mcp/McpCapabilityManager";

export * from "./visual-engine/planner/VisualPlanTypes";
export * from "./visual-engine/planner/VisualScenePlanner";
export * from "./visual-engine/planner/VisualPromptIntelligence";
export * from "./visual-engine/planner/RealisticEnvironmentRules";
export * from "./visual-engine/decision/AssetDecisionEngine";
export * from "./visual-engine/decision/AssetSecurityInspector";
export * from "./visual-engine/library/SmartAssetLibrary";
export * from "./visual-engine/jobs/GenerationJobManager";

