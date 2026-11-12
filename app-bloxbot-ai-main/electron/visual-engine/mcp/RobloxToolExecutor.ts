import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { mcpData, mcpError } from "../../studioQueries";
import { checkToolPermission } from "./RobloxPermissions";
import {
  compileToolInputSchema,
  KNOWN_STUDIO_TOOLS,
  categorizeToolName,
  parseToolInputSchema,
  type CompiledToolInputSchema,
} from "./RobloxToolSchemas";

export interface RobloxToolExecutorOptions {
  readonly serverIdentity: string;
  readonly serverGeneration?: () => number;
  readonly listTools: () => Promise<{ tools: Tool[] }>;
  readonly callUpstream: (
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Promise<CallToolResult>;
}

/**
 * OpenCode-facing execution guard. Discovery is always MCP tools/list; this class
 * only validates calls against that live schema and never synthesizes tools.
 */
export class RobloxToolExecutor {
  private capabilities: Tool[] = [];
  private generation = 0;
  private capabilityServerGeneration: number | null = null;
  private pendingDiscovery: {
    serverGeneration: number;
    promise: Promise<{ tools: Tool[] }>;
  } | null = null;
  private readonly compiledSchemas = new Map<string, CompiledToolInputSchema>();

  constructor(private readonly options: RobloxToolExecutorOptions) {}

  getServerIdentity(): string {
    return this.options.serverIdentity;
  }

  getGeneration(): number {
    return this.generation;
  }

  replaceCapabilities(tools: Tool[], serverGeneration = this.currentServerGeneration()): void {
    const nextCapabilities = tools.map((tool) => ({ ...tool }));
    const schemasByName = new Map(nextCapabilities.map((tool) => [tool.name, tool.inputSchema]));
    for (const [name, compiled] of this.compiledSchemas) {
      const schema = schemasByName.get(name);
      if (schema === undefined || JSON.stringify(schema) !== compiled.schemaKey) {
        this.compiledSchemas.delete(name);
      }
    }
    this.capabilities = nextCapabilities;
    this.capabilityServerGeneration = serverGeneration;
    this.generation += 1;
  }

  invalidate(): void {
    this.capabilities = [];
    this.capabilityServerGeneration = null;
    this.compiledSchemas.clear();
    this.generation += 1;
  }

  async listTools(): Promise<{ tools: Tool[] }> {
    const serverGeneration = this.currentServerGeneration();
    if (this.pendingDiscovery?.serverGeneration === serverGeneration) {
      return this.pendingDiscovery.promise;
    }

    const promise = this.discoverTools(serverGeneration);
    this.pendingDiscovery = { serverGeneration, promise };
    try {
      return await promise;
    } finally {
      if (this.pendingDiscovery?.promise === promise) this.pendingDiscovery = null;
    }
  }

  private async discoverTools(serverGeneration: number): Promise<{ tools: Tool[] }> {
    try {
      const result = await this.options.listTools();
      if (this.currentServerGeneration() !== serverGeneration) {
        throw new Error("Studio MCP connection changed during tools/list; retry capability discovery.");
      }
      if (!result || !Array.isArray(result.tools)) {
        throw new Error(`Invalid tools/list response from ${this.options.serverIdentity}.`);
      }
      this.replaceCapabilities(result.tools, serverGeneration);
      return result;
    } catch (cause) {
      if (this.currentServerGeneration() === serverGeneration) this.invalidate();
      throw cause;
    }
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    callOptions?: { signal?: AbortSignal },
  ): Promise<CallToolResult> {
    const currentServerGeneration = this.currentServerGeneration();
    if (
      this.capabilityServerGeneration !== null &&
      this.capabilityServerGeneration !== currentServerGeneration
    ) {
      this.invalidate();
    }

    let tool = this.capabilities.find((candidate) => candidate.name === name);
    if (!tool) {
      const result = await this.listTools();
      tool = result.tools.find((candidate) => candidate.name === name);
    }
    if (!tool) {
      return errorResult(`Tool '${name}' is not advertised by ${this.options.serverIdentity}.`);
    }

    const parsed = parseToolInputSchema(tool.inputSchema);
    const validationError = this.validateArguments(tool, args, parsed);
    if (validationError) return errorResult(validationError);

    const permission = checkToolPermission(name, args);
    if (!permission.allowed) return errorResult(permission.reason ?? "This action requires explicit approval.");

    const knownContext = KNOWN_STUDIO_TOOLS[name]?.contextRequirements;
    const schemaRequiresStudio =
      parsed.state === "ok" &&
      (parsed.requiredArgs.includes("studio_id") || Object.hasOwn(parsed.properties, "studio_id"));
    const categoryRequiresStudio =
      name !== "list_roblox_studios" &&
      ["core", "studio", "generation3d", "character"].includes(categorizeToolName(name));
    const requiresStudioId =
      knownContext?.requiresStudioId === true || schemaRequiresStudio || categoryRequiresStudio;
    if (requiresStudioId) {
      const studioId = args.studio_id;
      if (typeof studioId !== "string" || !studioId.trim()) {
        return errorResult(
          `Tool '${name}' requires a studio_id. Call list_roblox_studios first and use the intended Studio instance ID.`,
        );
      }
      const studioListTool = this.capabilities.find(
        (candidate) => candidate.name === "list_roblox_studios",
      );
      if (!studioListTool) {
        return errorResult(
          `Cannot verify Studio instance '${studioId}': ${this.options.serverIdentity} does not advertise 'list_roblox_studios'.`,
        );
      }
      const studioListSchema = parseToolInputSchema(studioListTool.inputSchema);
      const studioListValidationError = this.validateArguments(studioListTool, {}, studioListSchema);
      if (studioListValidationError) {
        return errorResult(
          `Cannot verify Studio instance '${studioId}': ${studioListValidationError}`,
        );
      }
      const listed = await this.options.callUpstream("list_roblox_studios", {}, callOptions);
      const listingError = mcpError(listed);
      if (listingError) return errorResult(listingError);
      const payload = mcpData(listed);
      const studios: unknown[] = Array.isArray(payload)
        ? payload
        : payload !== null && typeof payload === "object" && Array.isArray(payload.studios)
          ? payload.studios
          : [];
      const isConnected = studios.some((studio) => {
        if (studio === null || typeof studio !== "object") return false;
        const record = studio as Record<string, unknown>;
        return [record.studio_id, record.studioId, record.id].some((id) => String(id ?? "") === studioId);
      });
      if (!isConnected) {
        return errorResult(
          `Studio instance '${studioId}' is not currently listed by list_roblox_studios. Refresh Studio instances and choose a connected Studio.`,
        );
      }
    }

    // Forward exactly the tool name, arguments, and server result. In particular,
    // do not rewrite errors or silently substitute another MCP capability.
    return callOptions === undefined
      ? this.options.callUpstream(name, args)
      : this.options.callUpstream(name, args, callOptions);
  }

  private validateArguments(
    tool: Tool,
    args: Record<string, unknown>,
    parsed: ReturnType<typeof parseToolInputSchema>,
  ): string | null {
    if (parsed.state !== "ok") {
      return parsed.state === "malformed"
        ? `Cannot safely call '${tool.name}': Studio advertised a malformed input schema. ${parsed.errors.join(" ")}`
        : `Cannot safely call '${tool.name}': Studio did not advertise an input schema.`;
    }
    try {
      const schemaKey = JSON.stringify(tool.inputSchema);
      let compiled = this.compiledSchemas.get(tool.name);
      if (!compiled || compiled.schemaKey !== schemaKey) {
        compiled = compileToolInputSchema(tool.inputSchema);
        this.compiledSchemas.set(tool.name, compiled);
      }
      const validation = compiled.validate(args);
      if (!validation.valid) {
        return `Invalid arguments for '${tool.name}' according to Studio's advertised schema: ${validation.errorMessage ?? "schema validation failed"}`;
      }
    } catch (cause) {
      return `Cannot safely call '${tool.name}': Studio advertised an invalid input schema. ${cause instanceof Error ? cause.message : String(cause)}`;
    }
    return null;
  }

  private currentServerGeneration(): number {
    return this.options.serverGeneration?.() ?? 0;
  }
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Categories are useful for diagnostics, but never infer tool availability from a name. */
export function categoryForTool(tool: Tool) {
  return categorizeToolName(tool.name);
}
