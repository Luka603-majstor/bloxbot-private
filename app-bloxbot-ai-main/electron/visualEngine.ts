import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type {
  AssetManagerStatus,
  AssetManagerSystem,
  StudioMcpStatus,
} from "../src/types/desktop";
import type { VisualEngineReport } from "../src/types/visualEngine";
import type { StudioToolCallRecord } from "./services/StudioMcpBroker";
import { STUDIO_MCP_SERVER_NAME } from "../src/lib/studioMcp";
import {
  McpCapabilityManager,
  type McpCapabilityManagerDeps,
} from "./visual-engine/mcp/McpCapabilityManager";

/**
 * Compatibility cache for callers that need the last schemas, scoped by
 * the MCP server identity and connection generation.
 */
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

export interface VisualEngineDeps extends McpCapabilityManagerDeps {
  serverGeneration?(): number;
  now?(): number;
}

export function createVisualEngineReportCollector(deps: VisualEngineDeps) {
  const manager = new McpCapabilityManager(deps);
  return async (forceRefresh = false): Promise<VisualEngineReport> => {
    const report = await manager.buildReport(forceRefresh);
    if (report.toolsError === null) {
      visualEngineCapabilities.refresh(
        ROBLOX_STUDIO_MCP_SERVER_IDENTITY,
        [...manager.discovery.getCachedTools()],
        deps.serverGeneration?.() ?? 0,
      );
    } else {
      visualEngineCapabilities.invalidate(ROBLOX_STUDIO_MCP_SERVER_IDENTITY);
    }
    return report;
  };
}

/**
 * Builds the renderer report through the same capability manager used by the
 * execution path. A refresh always asks the live MCP server for its current
 * tool schemas; the executor cache remains scoped to the broker generation.
 */
export async function collectVisualEngineReport(
  deps: VisualEngineDeps,
  forceRefresh = true,
): Promise<VisualEngineReport> {
  return createVisualEngineReportCollector(deps)(forceRefresh);
}

export type { AssetManagerStatus, AssetManagerSystem, CallToolResult, StudioMcpStatus, Tool };
export type { StudioToolCallRecord };
export { McpCapabilityManager, type McpCapabilityManagerDeps };
export { VISUAL_TOOL_CATEGORIES } from "./visual-engine/mcp/RobloxToolRegistry";
export {
  KNOWN_STUDIO_TOOLS,
  categorizeToolName,
  parseToolInputSchema,
  validateToolArguments,
  validateInputSchemaArguments,
  type DiscoveredToolItem,
  type ArgumentValidationResult,
  type KnownToolDefinition,
  type ToolContextRequirements,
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
export { RobloxStudioSessionManager, type StudioSessionRecord } from "./visual-engine/mcp/RobloxStudioSessionManager";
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
export { RobloxCapabilityRegistry } from "./visual-engine/mcp/RobloxToolRegistry";
export * from "./visual-engine/planner/VisualPlanTypes";
export * from "./visual-engine/planner/VisualScenePlanner";
export * from "./visual-engine/planner/VisualPromptIntelligence";
export * from "./visual-engine/planner/RealisticEnvironmentRules";
export * from "./visual-engine/decision/AssetDecisionEngine";
export * from "./visual-engine/decision/AssetSecurityInspector";
export * from "./visual-engine/library/SmartAssetLibrary";
export * from "./visual-engine/jobs/GenerationJobManager";
