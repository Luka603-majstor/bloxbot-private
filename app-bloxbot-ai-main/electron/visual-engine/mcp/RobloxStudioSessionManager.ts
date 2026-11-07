import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mcpData, mcpError } from "../../studioQueries";
import type { StudioTarget, StudioTargetDiscovery } from "../../../src/types/studioTarget";

export interface StudioSessionRecord {
  studioId: string;
  placeId: string | null;
  name: string;
  connectedAt: number;
  lastSeenAt: number;
}

export class RobloxStudioSessionManager {
  private activeTargets: Map<string, StudioTarget> = new Map();
  private selectedStudioId: string | null = null;

  constructor(
    private readonly callUpstream: (
      name: string,
      args: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) => Promise<CallToolResult>,
  ) {}

  getSelectedStudioId(): string | null {
    return this.selectedStudioId;
  }

  setSelectedStudioId(studioId: string | null): void {
    if (studioId && !this.activeTargets.has(studioId)) {
      // Store pending selection even if not yet discovered
      this.selectedStudioId = studioId;
      return;
    }
    this.selectedStudioId = studioId;
  }

  getTargets(): readonly StudioTarget[] {
    return Array.from(this.activeTargets.values());
  }

  getTarget(studioId: string): StudioTarget | undefined {
    return this.activeTargets.get(studioId);
  }

  /**
   * Discovers connected Studio instances using `list_roblox_studios`.
   * Preserves place IDs and target keys.
   */
  async refreshStudioTargets(options?: { signal?: AbortSignal }): Promise<StudioTargetDiscovery> {
    const result = await this.callUpstream("list_roblox_studios", {}, options);
    const error = mcpError(result);
    if (error) {
      this.activeTargets.clear();
      throw new Error(error);
    }

    const data = mcpData(result) ?? {};
    const rawStudios: unknown[] = Array.isArray(data)
      ? data
      : Array.isArray(data.studios)
        ? data.studios
        : [];

    const newTargets = new Map<string, StudioTarget>();
    for (const raw of rawStudios) {
      if (raw === null || typeof raw !== "object") continue;
      const record = raw as Record<string, unknown>;
      const key = String(record.studio_id ?? record.studioId ?? record.id ?? "").trim();
      if (!key) continue;

      const placeId = record.place_id ?? record.placeId;
      const label = record.name ?? record.place_name ?? record.placeName ?? key;
      const target: StudioTarget = {
        key,
        label: typeof label === "string" && label.trim() ? label.trim() : key,
        detail: placeId ? `Place ${placeId}` : "Local place",
        placeId: placeId !== undefined && placeId !== null ? String(placeId) : null,
      };
      newTargets.set(key, target);
    }

    this.activeTargets = newTargets;

    // Auto-select first target if none selected or if selected is no longer valid
    if (this.selectedStudioId && !this.activeTargets.has(this.selectedStudioId)) {
      this.selectedStudioId = this.activeTargets.keys().next().value ?? null;
    } else if (!this.selectedStudioId && this.activeTargets.size > 0) {
      this.selectedStudioId = this.activeTargets.keys().next().value ?? null;
    }

    return {
      targets: Array.from(this.activeTargets.values()),
      selectedKey: this.selectedStudioId,
    };
  }

  /**
   * Validates whether a given studio_id is currently connected.
   */
  async verifyStudioInstance(studioId: string): Promise<boolean> {
    if (this.activeTargets.has(studioId)) return true;
    try {
      const discovery = await this.refreshStudioTargets();
      return discovery.targets.some((t) => t.key === studioId);
    } catch {
      return false;
    }
  }

  /**
   * Ensures a valid studio_id is provided, picking the currently selected instance
   * if none was explicitly passed.
   */
  async resolveStudioId(explicitStudioId?: string | null): Promise<string> {
    const targetId = explicitStudioId?.trim() || this.selectedStudioId;
    if (!targetId) {
      // Try discovering if empty
      const discovery = await this.refreshStudioTargets();
      if (discovery.targets.length === 0) {
        throw new Error(
          "No connected Roblox Studio instance found. Open Roblox Studio with MCP enabled.",
        );
      }
      return discovery.targets[0].key;
    }

    const isValid = await this.verifyStudioInstance(targetId);
    if (!isValid) {
      throw new Error(
        `Studio instance '${targetId}' is not connected. Active instances: ${Array.from(this.activeTargets.keys()).join(", ") || "none"}`,
      );
    }
    return targetId;
  }
}
