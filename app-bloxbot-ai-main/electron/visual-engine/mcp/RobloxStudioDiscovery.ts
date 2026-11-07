import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export interface RobloxStudioDiscoveryOptions {
  readonly listTools: () => Promise<{ tools: Tool[] }>;
  readonly onCapabilitiesChanged?: () => void;
}

export interface DiscoveryResult {
  ok: boolean;
  tools: Tool[];
  error: string | null;
  discoveredAt: number;
}

export class RobloxStudioDiscovery {
  private cachedTools: Tool[] = [];
  private lastDiscoveredAt = 0;
  private lastError: string | null = null;
  private sessionGeneration = 0;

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
    return this.cachedTools;
  }

  /**
   * Discovers tools from the running Roblox Studio MCP server using the MCP protocol.
   * Does NOT block the caller or throw; returns a structured DiscoveryResult.
   */
  async discoverTools(force = false): Promise<DiscoveryResult> {
    const now = Date.now();
    // Cache discovery for 5 seconds unless force refresh is requested
    if (!force && this.cachedTools.length > 0 && now - this.lastDiscoveredAt < 5_000) {
      return {
        ok: true,
        tools: this.cachedTools,
        error: null,
        discoveredAt: this.lastDiscoveredAt,
      };
    }

    try {
      const response = await this.options.listTools();
      this.cachedTools = response.tools ?? [];
      this.lastDiscoveredAt = now;
      this.lastError = null;
      this.sessionGeneration += 1;

      return {
        ok: true,
        tools: this.cachedTools,
        error: null,
        discoveredAt: now,
      };
    } catch (cause) {
      const errorMessage = cause instanceof Error ? cause.message : String(cause);
      this.lastError = errorMessage;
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
    this.cachedTools = [];
    this.lastDiscoveredAt = 0;
    this.sessionGeneration += 1;
  }
}
