import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export interface RobloxStudioDiscoveryOptions {
  readonly listTools: () => Promise<{ tools: Tool[] }>;
  readonly serverGeneration?: () => number;
  readonly onCapabilitiesChanged?: () => void;
}

export interface DiscoveryResult {
  ok: boolean;
  tools: Tool[];
  error: string | null;
  discoveredAt: number;
}

export class RobloxStudioDiscovery {
  private cachedTools: Tool[] | null = null;
  private lastDiscoveredAt = 0;
  private lastError: string | null = null;
  private sessionGeneration = 0;
  private cachedServerGeneration: number | null = null;

  constructor(private readonly options: RobloxStudioDiscoveryOptions) {}

  getSessionGeneration(): number {
    return this.sessionGeneration;
  }

  getLastDiscoveredAt(): number {
    return this.lastDiscoveredAt;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getCachedTools(): readonly Tool[] {
    return this.cachedTools ?? [];
  }

  /**
   * Discovers tools from the running Roblox Studio MCP server via tools/list.
   * Failures are returned as structured diagnostics instead of being thrown.
   */
  async discoverTools(force = false): Promise<DiscoveryResult> {
    const serverGeneration = this.options.serverGeneration?.() ?? 0;
    if (
      this.cachedServerGeneration !== null &&
      this.cachedServerGeneration !== serverGeneration
    ) {
      this.invalidateCache();
    }

    const now = Date.now();
    if (
      !force &&
      this.cachedTools !== null &&
      this.cachedServerGeneration === serverGeneration &&
      now - this.lastDiscoveredAt < 5_000
    ) {
      return {
        ok: true,
        tools: this.cachedTools,
        error: null,
        discoveredAt: this.lastDiscoveredAt,
      };
    }

    try {
      const response = await this.options.listTools();
      if ((this.options.serverGeneration?.() ?? 0) !== serverGeneration) {
        throw new Error("Studio MCP connection changed during tools/list; retry capability discovery.");
      }
      if (!response || !Array.isArray(response.tools)) {
        throw new Error("Studio MCP returned an invalid tools/list response.");
      }
      const changed =
        this.cachedTools !== null &&
        JSON.stringify(this.cachedTools) !== JSON.stringify(response.tools);
      this.cachedTools = response.tools;
      this.cachedServerGeneration = serverGeneration;
      this.lastDiscoveredAt = now;
      this.lastError = null;
      this.sessionGeneration += 1;
      if (changed) this.options.onCapabilitiesChanged?.();

      return {
        ok: true,
        tools: this.cachedTools,
        error: null,
        discoveredAt: now,
      };
    } catch (cause) {
      const errorMessage = cause instanceof Error ? cause.message : String(cause);
      if ((this.options.serverGeneration?.() ?? 0) === serverGeneration) {
        this.invalidateCache();
        this.lastError = errorMessage;
      }
      return {
        ok: false,
        tools: [],
        error: errorMessage,
        discoveredAt: now,
      };
    }
  }

  /**
   * Invalidates cached tools upon disconnection.
   */
  invalidateCache(): void {
    this.cachedTools = null;
    this.lastDiscoveredAt = 0;
    this.cachedServerGeneration = null;
    this.sessionGeneration += 1;
  }
}
