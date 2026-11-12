import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type {
  VisualCategorySummary,
  VisualToolCapability,
  VisualToolCategory,
  VisualToolStatus,
} from "../../../src/types/visualEngine";
import type { StudioToolCallRecord } from "../../services/StudioMcpBroker";
import {
  categorizeToolName,
  DiscoveredToolItem,
  KNOWN_STUDIO_TOOLS,
  parseToolInputSchema,
} from "./RobloxToolSchemas";
import { checkToolPermission, isPermissionError } from "./RobloxPermissions";
import { getToolFallbackAdvice, ServiceContext } from "./RobloxToolFallbacks";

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

const GENERATION_CATEGORIES: ReadonlySet<VisualToolCategory> = new Set([
  "generation3d",
  "character",
]);

export class RobloxCapabilityRegistry {
  private readonly discoveredTools = new Map<string, DiscoveredToolItem>();
  private serverIdentity = "roblox-studio";

  constructor(serverIdentity = "roblox-studio") {
    this.serverIdentity = serverIdentity;
  }

  setServerIdentity(identity: string): void {
    this.serverIdentity = identity;
  }

  clear(): void {
    this.discoveredTools.clear();
  }

  registerAdvertisedTools(
    tools: readonly Tool[],
    activity: readonly StudioToolCallRecord[] = [],
    services: ServiceContext = {
      blenderAvailable: false,
      blenderVersion: null,
      assetManagerRunning: false,
    },
  ): void {
    this.discoveredTools.clear();
    const activityByName = new Map<string, StudioToolCallRecord>();
    for (const record of activity) {
      if (!activityByName.has(record.name)) {
        activityByName.set(record.name, record);
      }
    }

    for (const tool of tools) {
      const category = categorizeToolName(tool.name);
      const parsed = parseToolInputSchema(tool.inputSchema);
      const record = activityByName.get(tool.name);
      const isRunning = record !== undefined && record.finishedAt === null;
      const policy = checkToolPermission(tool.name, {});
      const requiresPermissionWithoutArguments =
        parsed.state === "ok" && !policy.allowed && category !== "open_cloud";
      const lastCallRequiresPermission = record?.error && isPermissionError(record.error);

      let status: VisualToolStatus = parsed.state === "ok" ? "available" : "unsupported";
      if (parsed.state === "ok" && (lastCallRequiresPermission || requiresPermissionWithoutArguments)) {
        status = "requires_permission";
      } else if (
        parsed.state === "ok" &&
        isRunning &&
        GENERATION_CATEGORIES.has(category)
      ) {
        status = "generation_running";
      }

      const known = KNOWN_STUDIO_TOOLS[tool.name];
      const fallbackAdvice = getToolFallbackAdvice(tool.name, services);

      const item: DiscoveredToolItem = {
        name: tool.name,
        description:
          typeof tool.description === "string" && tool.description.trim()
            ? tool.description.trim()
            : known?.description ?? "",
        inputSchema: tool.inputSchema,
        requiredArgs: parsed.requiredArgs,
        optionalArgs: parsed.optionalArgs,
        serverIdentity: this.serverIdentity,
        status,
        schemaState: parsed.state,
        category,
        lastError:
          record?.error ?? (requiresPermissionWithoutArguments ? policy.reason ?? null : null),
        discovered: true,
        contextRequirements: known?.contextRequirements,
        fallback: fallbackAdvice.hasFallback ? fallbackAdvice.advice : null,
      };

      this.discoveredTools.set(tool.name, item);
    }
  }

  /**
   * Fills in catalog tools that were not advertised by the server so the system
   * knows what features are missing without assuming they exist.
   */
  registerCatalogFallbacks(
    connectionState: "connected" | "starting" | "not_installed" | "unavailable",
    services: ServiceContext = {
      blenderAvailable: false,
      blenderVersion: null,
      assetManagerRunning: false,
    },
  ): void {
    const missingStatus: VisualToolStatus =
      connectionState === "connected"
        ? "unsupported"
        : connectionState === "not_installed"
          ? "unavailable"
          : "connection_error";

    for (const [name, known] of Object.entries(KNOWN_STUDIO_TOOLS)) {
      if (this.discoveredTools.has(name)) continue;

      const fallbackAdvice = getToolFallbackAdvice(name, services);
      const item: DiscoveredToolItem = {
        name,
        description: known.description,
        inputSchema: null,
        requiredArgs: [],
        optionalArgs: [],
        serverIdentity: this.serverIdentity,
        status: missingStatus,
        schemaState: "missing",
        category: known.category,
        lastError: null,
        discovered: false,
        contextRequirements: known.contextRequirements,
        fallback: fallbackAdvice.hasFallback ? fallbackAdvice.advice : null,
      };

      this.discoveredTools.set(name, item);
    }
  }

  getTool(name: string): DiscoveredToolItem | undefined {
    return this.discoveredTools.get(name);
  }

  hasTool(name: string): boolean {
    const tool = this.discoveredTools.get(name);
    return tool !== undefined && tool.discovered;
  }

  isToolUsable(name: string): boolean {
    const tool = this.discoveredTools.get(name);
    return tool !== undefined && (tool.status === "available" || tool.status === "generation_running");
  }

  getAllCapabilities(): VisualToolCapability[] {
    const order = new Map(VISUAL_TOOL_CATEGORIES.map((c, i) => [c.id, i]));
    return Array.from(this.discoveredTools.values())
      .map((item) => ({
        name: item.name,
        description: item.description,
        category: item.category,
        status: item.status,
        discovered: item.discovered,
        schemaState: item.schemaState,
        requiredArgs: item.requiredArgs,
        optionalArgs: item.optionalArgs,
        serverIdentity: item.serverIdentity,
        inputSchema: item.inputSchema,
        lastError: item.lastError,
      }))
      .sort(
        (a, b) =>
          (order.get(a.category) ?? order.size) - (order.get(b.category) ?? order.size) ||
          a.name.localeCompare(b.name),
      );
  }

  getCategorySummaries(): VisualCategorySummary[] {
    const capabilities = this.getAllCapabilities();
    return VISUAL_TOOL_CATEGORIES.map((cat) => {
      const members = capabilities.filter((t) => t.category === cat.id);
      const usable = members.filter(
        (t) => t.status === "available" || t.status === "generation_running",
      ).length;
      return {
        id: cat.id,
        label: cat.label,
        total: members.length,
        usable,
      };
    }).filter((summary) => summary.total > 0);
  }
}
