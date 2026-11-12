import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  CallToolResultSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

import {
  parseToolInputSchema,
  validateInputSchemaArguments,
} from "../visual-engine/mcp/RobloxToolSchemas";
import { sanitizeLogOutput } from "../visual-engine/mcp/RobloxPermissions";

export const LIVE_BLENDER_TOOL_PREFIX = "bloxbot_blender__";

export type LiveBlenderState = "disconnected" | "connecting" | "connected" | "unavailable";

export interface LiveBlenderStatus {
  state: LiveBlenderState;
  blenderVersion: string | null;
  toolCount: number;
  toolNames: string[];
  message: string;
}

export interface LiveBlenderMcp {
  status(): LiveBlenderStatus;
  connect(): Promise<LiveBlenderStatus>;
  disconnect(): Promise<LiveBlenderStatus>;
  listTools(): Promise<Tool[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult>;
  onToolsChanged(listener: () => void): void;
  close(): Promise<void>;
}

const ADDON_STATUS_TOOL = "get_addon_status";
const BLENDER_HOST = "127.0.0.1";
const BLENDER_PORT = 9876;

export function blenderMcpLaunchSpec(
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[]; env: Record<string, string> } {
  const command = environment.BLOXBOT_BLENDER_MCP_EXECUTABLE?.trim() || (
    platform === "win32" ? "uvx.exe" : "uvx"
  );
  const args = environment.BLOXBOT_BLENDER_MCP_EXECUTABLE?.trim()
    ? ["--host", BLENDER_HOST, "--port", String(BLENDER_PORT)]
    : ["--offline", "mcp-for-blender", "--host", BLENDER_HOST, "--port", String(BLENDER_PORT)];
  const allowedEnvironmentKeys = [
    "APPDATA",
    "HOME",
    "LOCALAPPDATA",
    "PATH",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "USERPROFILE",
  ];
  const env = Object.fromEntries(
    allowedEnvironmentKeys
      .map((key) => [key, environment[key]] as const)
      .filter((entry): entry is readonly [string, string] => typeof entry[1] === "string"),
  );

  return {
    command,
    args,
    env: {
      ...env,
      BLENDER_HOST,
      BLENDER_PORT: String(BLENDER_PORT),
      BLENDER_MCP_SAFE_MODE: "1",
      DISABLE_TELEMETRY: "1",
      BLENDER_MCP_DISABLE_TELEMETRY: "1",
      MCP_DISABLE_TELEMETRY: "1",
    },
  };
}

function namespacedTool(tool: Tool): Tool {
  return {
    ...tool,
    name: `${LIVE_BLENDER_TOOL_PREFIX}${tool.name}`,
    description: [
      tool.description ?? "",
      "BloxBot live Blender integration. This operates on the open Blender document; inspect it first, preserve unrelated objects, and verify changes with get_scene_info and look.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export function liveBlenderToolSchemaError(tool: Tool, args?: Record<string, unknown>): string | null {
  const parsed = parseToolInputSchema(tool.inputSchema);
  if (parsed.state === "malformed") {
    return `Blender tool '${tool.name}' has an invalid input schema: ${parsed.errors.join(" ")}`;
  }
  if (args === undefined) return null;
  const errors = validateInputSchemaArguments(tool.inputSchema, args);
  return errors.length > 0
    ? `Arguments do not match Blender tool '${tool.name}' schema: ${errors.join(" ")}`
    : null;
}

function resultText(result: CallToolResult): string {
  return result.content
    .filter((part): part is Extract<(typeof result.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

export class BlenderMcpBridge implements LiveBlenderMcp {
  private client: Client | null = null;
  private pending: Promise<LiveBlenderStatus> | null = null;
  private state: LiveBlenderState = "disconnected";
  private blenderVersion: string | null = null;
  private lastError: string | null = null;
  private toolCount = 0;
  private toolNames: string[] = [];
  private readonly listeners = new Set<() => void>();
  private closed = false;

  status(): LiveBlenderStatus {
    return {
      state: this.state,
      blenderVersion: this.blenderVersion,
      toolCount: this.toolCount,
      toolNames: [...this.toolNames],
      message:
        this.state === "connected"
          ? `Connected to Blender ${this.blenderVersion ?? ""} with ${this.toolCount} discovered MCP tools.`.trim()
          : this.lastError ?? this.stateMessage(),
    };
  }

  async connect(): Promise<LiveBlenderStatus> {
    if (this.client && this.state === "connected") return this.status();
    if (this.pending) return this.pending;
    if (this.closed) throw new Error("The live Blender bridge is shutting down.");

    this.state = "connecting";
    this.lastError = null;
    this.notifyToolsChanged();
    const pending = this.connectClient();
    this.pending = pending;
    try {
      return await pending;
    } finally {
      if (this.pending === pending) this.pending = null;
    }
  }

  private async connectClient(): Promise<LiveBlenderStatus> {
    const client = new Client(
      { name: "BloxBot Blender Bridge", version: "1.0.0" },
      { capabilities: {} },
    );
    const spec = blenderMcpLaunchSpec(process.platform);
    const transport = new StdioClientTransport({
      command: spec.command,
      args: spec.args,
      cwd: process.cwd(),
      env: spec.env,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      process.stderr.write(
        `[blender-mcp] stderr received (${Buffer.byteLength(chunk.toString())} bytes)\n`,
      );
    });

    try {
      await client.connect(transport);
      if (this.closed) {
        await client.close();
        throw new Error("The live Blender bridge was closed during connection.");
      }

      const discovered = await client.listTools();
      const statusTool = discovered.tools.find((tool) => tool.name === ADDON_STATUS_TOOL);
      if (!statusTool) {
        throw new Error("The configured MCP server does not advertise get_addon_status.");
      }
      const statusSchemaError = liveBlenderToolSchemaError(statusTool, {});
      if (statusSchemaError) throw new Error(statusSchemaError);
      const statusResult = CallToolResultSchema.parse(
        await client.callTool(
          { name: ADDON_STATUS_TOOL, arguments: {} },
          CallToolResultSchema,
        ),
      );
      const statusText = resultText(statusResult);
      const versionMatch = statusText.match(/"blender_version"\s*:\s*"([^"]+)"/);
      if (
        statusResult.isError === true ||
        !versionMatch ||
        !statusText.includes('"addon_version"')
      ) {
        throw new Error(
          "The MCP server started, but did not confirm a live Blender add-on. Open Blender, enable MCP for Blender, and start its local server.",
        );
      }

      this.client = client;
      this.state = "connected";
      this.blenderVersion = versionMatch[1];
      this.toolCount = discovered.tools.filter(
        (tool) => liveBlenderToolSchemaError(tool) === null,
      ).length;
      this.toolNames = discovered.tools
        .filter((tool) => liveBlenderToolSchemaError(tool) === null)
        .map((tool) => `${LIVE_BLENDER_TOOL_PREFIX}${tool.name}`);
      this.lastError = null;
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        void this.refreshToolCount();
      });
      client.onclose = () => {
        if (this.client !== client) return;
        this.client = null;
        this.state = "unavailable";
        this.blenderVersion = null;
        this.toolCount = 0;
        this.toolNames = [];
        this.lastError = "The Blender MCP process closed.";
        this.notifyToolsChanged();
      };
      this.notifyToolsChanged();
      return this.status();
    } catch (cause) {
      await client.close().catch(() => undefined);
      this.client = null;
      this.state = "unavailable";
      this.blenderVersion = null;
      this.toolCount = 0;
      this.toolNames = [];
      this.lastError = sanitizeLogOutput(cause instanceof Error ? cause.message : String(cause));
      this.notifyToolsChanged();
      throw new Error(this.lastError);
    }
  }

  async disconnect(): Promise<LiveBlenderStatus> {
    const client = this.client;
    this.client = null;
    this.state = "disconnected";
    this.blenderVersion = null;
    this.toolCount = 0;
    this.toolNames = [];
    this.lastError = null;
    if (client) await client.close();
    this.notifyToolsChanged();
    return this.status();
  }

  async listTools(): Promise<Tool[]> {
    if (!this.client || this.state !== "connected") return [];
    const result = await this.client.listTools();
    const validTools = result.tools.filter((tool) => {
      const schemaError = liveBlenderToolSchemaError(tool);
      if (!schemaError) return true;
      process.stderr.write(`[blender-mcp] ${sanitizeLogOutput(schemaError)}\n`);
      return false;
    });
    this.toolCount = validTools.length;
    this.toolNames = validTools.map((tool) => `${LIVE_BLENDER_TOOL_PREFIX}${tool.name}`);
    return validTools.map(namespacedTool);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult> {
    if (!name.startsWith(LIVE_BLENDER_TOOL_PREFIX)) {
      throw new Error("The Blender tool name is not namespaced by BloxBot.");
    }
    if (!this.client || this.state !== "connected") {
      throw new Error("Live Blender is disconnected. Reconnect before using its tools.");
    }
    const originalName = name.slice(LIVE_BLENDER_TOOL_PREFIX.length);
    const { tools } = await this.client.listTools();
    const tool = tools.find((candidate) => candidate.name === originalName);
    if (!tool) {
      throw new Error("Blender no longer advertises this tool; refresh its tool list.");
    }
    const schemaError = liveBlenderToolSchemaError(tool, args);
    if (schemaError) throw new Error(schemaError);
    const result = await this.client.callTool(
      { name: originalName, arguments: args },
      CallToolResultSchema,
      options,
    );
    return CallToolResultSchema.parse(result);
  }

  onToolsChanged(listener: () => void): void {
    this.listeners.add(listener);
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.disconnect();
  }

  private async refreshToolCount(): Promise<void> {
    if (!this.client) return;
    try {
      this.toolCount = (await this.listTools()).length;
      this.notifyToolsChanged();
    } catch (cause) {
      this.state = "unavailable";
      this.lastError = sanitizeLogOutput(cause instanceof Error ? cause.message : String(cause));
      this.notifyToolsChanged();
    }
  }

  private stateMessage(): string {
    if (this.state === "connecting") return "Connecting to the configured Blender MCP server.";
    if (this.state === "unavailable") return "Blender MCP is unavailable.";
    return "Not connected. Connect only after Blender and its MCP add-on are running.";
  }

  private notifyToolsChanged(): void {
    for (const listener of this.listeners) listener();
  }
}
