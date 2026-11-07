import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type {
  AssetManagerStatus,
  AssetManagerSystem,
  StudioMcpStatus,
} from "../../../src/types/desktop";
import type {
  VisualEngineReport,
  VisualGenerationJob,
} from "../../../src/types/visualEngine";
import type { StudioToolCallRecord } from "../../services/StudioMcpBroker";
import { RobloxStudioDiscovery } from "./RobloxStudioDiscovery";
import { RobloxCapabilityRegistry } from "./RobloxToolRegistry";
import { RobloxStudioSessionManager } from "./RobloxStudioSessionManager";
import { RobloxToolExecutor } from "./RobloxToolExecutor";
import { categorizeToolName } from "./RobloxToolSchemas";
import { ServiceContext } from "./RobloxToolFallbacks";

export interface McpCapabilityManagerDeps {
  listTools(): Promise<{ tools: Tool[] }>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<any>;
  toolActivity(): Promise<readonly StudioToolCallRecord[]>;
  mcpStatus(): Promise<StudioMcpStatus>;
  assetManagerStatus(): Promise<AssetManagerStatus>;
  assetSystem(): Promise<AssetManagerSystem | null>;
  now?(): number;
}

const JOB_RETENTION_MS = 10 * 60 * 1000;
const MAX_JOBS = 20;

export class McpCapabilityManager {
  readonly discovery: RobloxStudioDiscovery;
  readonly registry: RobloxCapabilityRegistry;
  readonly sessionManager: RobloxStudioSessionManager;
  readonly executor: RobloxToolExecutor;

  constructor(private readonly deps: McpCapabilityManagerDeps) {
    this.discovery = new RobloxStudioDiscovery({
      listTools: deps.listTools,
    });
    this.registry = new RobloxCapabilityRegistry("roblox-studio");
    this.sessionManager = new RobloxStudioSessionManager(deps.callTool);
    this.executor = new RobloxToolExecutor({
      serverIdentity: "roblox-studio",
      listTools: deps.listTools,
      callUpstream: deps.callTool,
    });
  }

  async buildReport(): Promise<VisualEngineReport> {
    const now = this.deps.now ? this.deps.now() : Date.now();

    const [connection, discoveryResult, targetDiscovery, activity, assetStatus, assetSystem] =
      await Promise.all([
        this.deps.mcpStatus().catch((): StudioMcpStatus => ({ state: "unavailable" })),
        this.discovery.discoverTools(),
        this.sessionManager.refreshStudioTargets().then(
          (res) => ({ ok: true as const, targets: res.targets }),
          (err) => ({
            ok: false as const,
            error: err instanceof Error ? err.message : String(err),
          }),
        ),
        this.deps.toolActivity().catch(() => [] as readonly StudioToolCallRecord[]),
        this.deps.assetManagerStatus().catch(
          (): AssetManagerStatus => ({
            state: "unavailable",
            message: "The Asset Manager status is unavailable.",
            pythonAvailable: false,
          }),
        ),
        this.deps.assetSystem().catch(() => null),
      ]);

    const serviceContext: ServiceContext = {
      blenderAvailable: assetSystem?.blender?.available === true,
      blenderVersion: assetSystem?.blender?.version ?? null,
      assetManagerRunning: assetStatus.state === "running",
    };

    if (discoveryResult.ok) {
      this.registry.registerAdvertisedTools(discoveryResult.tools, activity, serviceContext);
    }
    this.registry.registerCatalogFallbacks(connection.state, serviceContext);

    // Sync executor cache
    if (discoveryResult.ok) {
      this.executor.replaceCapabilities(discoveryResult.tools);
    } else {
      this.executor.invalidate();
    }

    const capabilities = this.registry.getAllCapabilities();
    const categories = this.registry.getCategorySummaries();

    // Compute generation jobs
    const cutoff = now - JOB_RETENTION_MS;
    const generationJobs: VisualGenerationJob[] = activity
      .filter((record) => {
        const cat = categorizeToolName(record.name);
        if (cat !== "generation3d" && cat !== "character") return false;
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
      studios: targetDiscovery.ok ? [...targetDiscovery.targets] : [],
      studiosError: targetDiscovery.ok ? null : targetDiscovery.error,
      toolsError: discoveryResult.ok ? null : discoveryResult.error,
      tools: capabilities,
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
      discoveredAt: now,
    };
  }
}
