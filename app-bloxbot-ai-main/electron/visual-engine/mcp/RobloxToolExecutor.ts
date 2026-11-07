import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { mcpData, mcpError } from "../../studioQueries";
import { checkToolPermission } from "./RobloxPermissions";
import {
  KNOWN_STUDIO_TOOLS,
  categorizeToolName,
  parseToolInputSchema,
  validateInputSchemaArguments,
} from "./RobloxToolSchemas";

export interface RobloxToolExecutorOptions {
  readonly serverIdentity: string;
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

  constructor(private readonly options: RobloxToolExecutorOptions) { }

  getServerIdentity(): string {
    return this.options.serverIdentity;
  }

  getGeneration(): number {
    return this.generation;
  }

  replaceCapabilities(tools: Tool[]): void {
    this.capabilities = tools.map((tool) => ({ ...tool }));
    this.generation += 1;
  }

  invalidate(): void {
    this.capabilities = [];
    this.generation += 1;
  }

  async listTools(): Promise<{ tools: Tool[] }> {
    const result = await this.options.listTools();
    this.replaceCapabilities(result.tools);
    return result;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    callOptions?: { signal?: AbortSignal },
  ): Promise<CallToolResult> {
    let tool = this.capabilities.find((candidate) => candidate.name === name);
    if (!tool) {
      const result = await this.listTools();
      tool = result.tools.find((candidate) => candidate.name === name);
    }
    if (!tool) return errorResult(`Tool '${name}' is not advertised by ${this.options.serverIdentity}.`);

    const parsed = parseToolInputSchema(tool.inputSchema);
    if (parsed.state === "malformed") {
      return errorResult(
        `Cannot safely call '${name}': Studio advertised a malformed input schema. ${parsed.errors.join(" ")}`,
      );
    }
    if (parsed.state === "ok") {
      const validation = validateInputSchemaArguments(tool.inputSchema, args);
      if (validation.length > 0) return errorResult(validation.join(" "));
    }

    const permission = checkToolPermission(name, args);
    if (!permission.allowed) return errorResult(permission.reason ?? "This action requires explicit approval.");

    const knownContext = KNOWN_STUDIO_TOOLS[name]?.contextRequirements;
    const schemaRequiresStudio = parsed.state === "ok" &&
      (parsed.requiredArgs.includes("studio_id") || Object.hasOwn(parsed.properties, "studio_id"));
    const requiresStudioId = knownContext?.requiresStudioId === true || schemaRequiresStudio;
    if (requiresStudioId) {
      const studioId = args.studio_id;
      if (typeof studioId !== "string" || !studioId.trim()) {
        return errorResult(`Tool '${name}' requires a studio_id. Call list_roblox_studios first and use the intended Studio instance ID.`);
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
        return errorResult(`Studio instance '${studioId}' is not currently listed by list_roblox_studios. Refresh Studio instances and choose a connected Studio.`);
      }
      const datamodelProperty = parsed.state === "ok" ? parsed.properties.datamodel_type : undefined;
      if (
        name === "multi_edit" &&
        args.datamodel_type !== undefined &&
        args.datamodel_type !== "Edit"
      ) {
        return errorResult("Tool 'multi_edit' only supports the Edit datamodel.");
      }
      if (name === "execute_luau" && datamodelProperty !== null && typeof datamodelProperty === "object") {
        const enumValues = (datamodelProperty as Record<string, unknown>).enum;
        if (Array.isArray(enumValues) && !enumValues.some((value) => value === args.datamodel_type)) {
          return errorResult(`The datamodel_type is not supported by this Studio MCP schema. Choose one of: ${enumValues.filter((value): value is string => typeof value === "string").join(", ")}.`);
        }
      }
    }

    // Forward exactly the tool name, arguments, and server result. In particular,
    // do not rewrite errors or silently substitute another MCP capability.
    return callOptions === undefined
      ? this.options.callUpstream(name, args)
      : this.options.callUpstream(name, args, callOptions);
  }
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Categories are useful for diagnostics, but never infer tool availability from a name. */
export function categoryForTool(tool: Tool) {
  return categorizeToolName(tool.name);
}
