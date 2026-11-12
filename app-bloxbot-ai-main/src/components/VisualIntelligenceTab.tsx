import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  Boxes,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Cloud,
  Compass,
  Image as ImageIcon,
  Layers,
  Palette,
  RefreshCw,
  Search,
  Sparkles,
  User,
  Video,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";

import { useVisualEngine } from "@/hooks/useVisualEngine";
import {
  type Advanced3DModelPlan,
  type AssetReusePreference,
  type GeometryQuality,
  MODELING_STRATEGIES,
  type ModelCategory,
  type ModelingStrategy,
  type ModelToolCapability,
  planAdvanced3DModel,
} from "@/lib/advanced3DModeling";
import { desktop } from "@/lib/desktop";
import {
  type AssetCategory,
  DEFAULT_LIBRARY_INDEX,
  type EnhancedPrompt,
  enhanceVisualPrompt,
  SmartAssetLibrary,
  type VisualScenePlan,
  VisualScenePlanner,
} from "@/lib/visualEngine";
import { useStudioTargetOptional } from "@/providers/StudioTargetProvider";
import type {
  VisualEngineReport,
  VisualToolCapability,
  VisualToolStatus,
} from "@/types/visualEngine";

const STATUS_STYLES: Record<VisualToolStatus, { label: string; className: string }> = {
  available: {
    label: "Available",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  generation_running: {
    label: "Running",
    className: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  requires_permission: {
    label: "Needs permission",
    className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  unsupported: {
    label: "Not in this Studio",
    className: "border-border bg-muted text-muted-foreground",
  },
  unavailable: {
    label: "Unavailable",
    className: "border-border bg-muted text-muted-foreground",
  },
  connection_error: {
    label: "Connection error",
    className: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
  },
};

function StatusBadge({ status }: { status: VisualToolStatus }) {
  const style = STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${style.className}`}
    >
      {style.label}
    </span>
  );
}

interface FeatureCheck {
  id: string;
  label: string;
  icon: typeof Boxes;
  tools: readonly string[];
  detail: (report: VisualEngineReport) => string | null;
}

const FEATURES: readonly FeatureCheck[] = [
  {
    id: "mesh",
    label: "Mesh generation",
    icon: Boxes,
    tools: ["generate_mesh"],
    detail: () => null,
  },
  {
    id: "scene",
    label: "Scene generation",
    icon: Layers,
    tools: ["generate_scene", "generate_procedural_model"],
    detail: () => null,
  },
  {
    id: "avatar",
    label: "Avatar generation",
    icon: User,
    tools: ["generate_avatar", "auto_setup_avatar"],
    detail: () => null,
  },
  {
    id: "texture",
    label: "Texture generation",
    icon: ImageIcon,
    tools: ["generate_texture"],
    detail: () => null,
  },
  {
    id: "material",
    label: "Material generation",
    icon: Palette,
    tools: ["generate_material"],
    detail: () => null,
  },
  {
    id: "asset-search",
    label: "Asset search & insert",
    icon: Search,
    tools: ["search_asset", "insert_asset"],
    detail: () => null,
  },
  {
    id: "playtest",
    label: "Playtest controls",
    icon: Video,
    tools: ["start_stop_play", "screen_capture", "get_console_output"],
    detail: () => null,
  },
  {
    id: "docs",
    label: "Docs & skills",
    icon: BookOpen,
    tools: ["http_get", "skill", "list_skills"],
    detail: () => null,
  },
  {
    id: "open-cloud",
    label: "Open Cloud",
    icon: Cloud,
    tools: ["open_cloud_invoke"],
    detail: () => "Requires explicit Studio permissions; never enabled automatically.",
  },
  {
    id: "blender",
    label: "Local Blender assets",
    icon: Layers,
    tools: [],
    detail: (report) =>
      report.services.blender.available
        ? `Blender ${report.services.blender.version ?? ""} detected via the Asset Manager.`
        : (report.services.blender.reason ?? "Blender is not available."),
  },
  {
    id: "animation",
    label: "Animation workflow",
    icon: Video,
    tools: [],
    detail: (report) =>
      report.services.animationWorkflow
        ? "The Asset Manager agent pipeline (including the animation agent) is running."
        : "Start the Asset Manager to enable the animation agent pipeline.",
  },
];

function featureStatus(
  feature: FeatureCheck,
  report: VisualEngineReport,
): {
  status: VisualToolStatus | "service_available" | "service_unavailable";
  detail: string | null;
} {
  if (feature.id === "blender") {
    return {
      status: report.services.blender.available ? "service_available" : "service_unavailable",
      detail: feature.detail(report),
    };
  }
  if (feature.id === "animation") {
    return {
      status: report.services.animationWorkflow ? "service_available" : "service_unavailable",
      detail: feature.detail(report),
    };
  }
  const members = feature.tools
    .map((name) => report.tools.find((tool) => tool.name === name))
    .filter((tool): tool is VisualToolCapability => tool !== undefined);
  const usable = members.filter(
    (tool) => tool.status === "available" || tool.status === "generation_running",
  );
  if (usable.length > 0) {
    return {
      status: usable.some((tool) => tool.status === "generation_running")
        ? "generation_running"
        : "available",
      detail: feature.detail(report),
    };
  }
  const permission = members.find((tool) => tool.status === "requires_permission");
  if (permission) return { status: "requires_permission", detail: feature.detail(report) };
  const connection = members.find((tool) => tool.status === "connection_error");
  if (connection) return { status: "connection_error", detail: feature.detail(report) };
  return {
    status:
      members.length === 0 || members.every((tool) => tool.status === "unavailable")
        ? "unavailable"
        : "unsupported",
    detail: feature.detail(report),
  };
}

function FeatureBadge({ status }: { status: ReturnType<typeof featureStatus>["status"] }) {
  if (status === "service_available") {
    return (
      <span className="inline-flex shrink-0 items-center rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
        Available
      </span>
    );
  }
  if (status === "service_unavailable") {
    return <StatusBadge status="unavailable" />;
  }
  return <StatusBadge status={status} />;
}

function ToolRow({ tool }: { tool: VisualToolCapability }) {
  const args = [...tool.requiredArgs, ...tool.optionalArgs];
  return (
    <li className="rounded-md border border-border/60 px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <code className="break-all text-xs font-medium text-foreground">{tool.name}</code>
          {!tool.discovered ? (
            <span className="ml-1.5 text-[10px] text-muted-foreground">(catalog)</span>
          ) : null}
        </div>
        <StatusBadge status={tool.status} />
      </div>
      {tool.description ? (
        <p className="mt-1 break-words text-[11px] leading-4 text-muted-foreground">
          {tool.description}
        </p>
      ) : null}
      {args.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {tool.requiredArgs.map((name) => (
            <code
              key={name}
              className="rounded bg-muted px-1 py-0.5 text-[10px] text-foreground"
              title="Required argument"
            >
              {name}*
            </code>
          ))}
          {tool.optionalArgs.map((name) => (
            <code
              key={name}
              className="rounded bg-muted/60 px-1 py-0.5 text-[10px] text-muted-foreground"
              title="Optional argument"
            >
              {name}
            </code>
          ))}
        </div>
      ) : null}
      {tool.schemaState !== "ok" ? (
        <p className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
          {tool.schemaState === "malformed"
            ? "Studio sent a malformed input schema. Calls are disabled."
            : "Studio did not provide an input schema. Calls are disabled."}
        </p>
      ) : null}
      {tool.discovered && tool.inputSchema !== null ? (
        <details className="mt-2 text-[10px]">
          <summary className="cursor-pointer text-muted-foreground">
            Full input schema · {tool.serverIdentity}
          </summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted/50 p-2 text-[10px] leading-4 text-foreground">
            {JSON.stringify(tool.inputSchema, null, 2)}
          </pre>
        </details>
      ) : null}
      {tool.lastError ? (
        <p className="mt-1 break-words text-[10px] leading-4 text-red-600 dark:text-red-400">
          {tool.lastError}
        </p>
      ) : null}
    </li>
  );
}

function CategoryGroup({
  label,
  tools,
  defaultOpen,
}: {
  label: string;
  tools: VisualToolCapability[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const usable = tools.filter(
    (tool) => tool.status === "available" || tool.status === "generation_running",
  ).length;
  return (
    <div className="rounded-lg border border-border/70">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        <ChevronRight
          aria-hidden="true"
          size={13}
          className={`shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="text-xs font-medium">{label}</span>
        <span className="ml-auto text-[10px] tabular-nums text-muted-foreground">
          {usable}/{tools.length} usable
        </span>
      </button>
      {open ? (
        <ul className="space-y-1.5 px-3 pb-3">
          {tools.map((tool) => (
            <ToolRow key={tool.name} tool={tool} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const MCP_STATE_LABELS: Record<VisualEngineReport["studioMcp"], string> = {
  starting: "Starting",
  connected: "Connected",
  not_installed: "Not installed",
  unavailable: "Unavailable",
};

const STRATEGY_LABELS: Record<string, { label: string; badgeClass: string }> = {
  strategy_a_search: {
    label: "Strategy A: Search Catalog",
    badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  strategy_b_ai_generation: {
    label: "Strategy B: Studio AI Gen",
    badgeClass: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  strategy_c_blender: {
    label: "Strategy C: Blender 3D",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  strategy_d_modular: {
    label: "Strategy D: Modular Kit",
    badgeClass: "border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300",
  },
  strategy_unavailable: {
    label: "No verified route",
    badgeClass: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  },
};

export default function VisualIntelligenceTab() {
  const { data: report, isPending, isFetching, error, refetch } = useVisualEngine();
  const queryClient = useQueryClient();
  const liveBlender = useQuery({
    queryKey: ["live-blender-mcp-status"],
    queryFn: desktop.getLiveBlenderMcpStatus,
    refetchInterval: 3000,
  });
  const connectBlender = useMutation({
    mutationFn: desktop.connectLiveBlenderMcp,
    onSuccess: (status) => queryClient.setQueryData(["live-blender-mcp-status"], status),
    onError: () => void queryClient.invalidateQueries({ queryKey: ["live-blender-mcp-status"] }),
  });
  const disconnectBlender = useMutation({
    mutationFn: desktop.disconnectLiveBlenderMcp,
    onSuccess: (status) => queryClient.setQueryData(["live-blender-mcp-status"], status),
    onError: () => void queryClient.invalidateQueries({ queryKey: ["live-blender-mcp-status"] }),
  });
  const openBlenderSetup = useMutation({
    mutationFn: () => desktop.openUrl("https://github.com/ahujasid/mcp-for-blender"),
  });
  const selectedStudio = useStudioTargetOptional()?.selected ?? null;
  const [showAllTools, setShowAllTools] = useState(false);

  // Visual Scene Planning & Prompt Enhancement Interactive State
  const [promptInput, setPromptInput] = useState(
    "Realistic European cobblestone street with brick apartments and cafe",
  );
  const [activePlan, setActivePlan] = useState<VisualScenePlan | null>(null);
  const [enhancedPrompt, setEnhancedPrompt] = useState<EnhancedPrompt | null>(null);
  const [modelPrompt, setModelPrompt] = useState(
    "Detailed modern European residential building with modular facade and separate window assemblies",
  );
  const [modelStyle, setModelStyle] = useState("");
  const [modelDimensions, setModelDimensions] = useState("");
  const [modelCategory, setModelCategory] = useState<ModelCategory | "auto">("auto");
  const [modelingStrategy, setModelingStrategy] = useState<"auto" | ModelingStrategy>("auto");
  const [assetReusePreference, setAssetReusePreference] = useState<AssetReusePreference>("prefer");
  const [geometryQuality, setGeometryQuality] = useState<GeometryQuality>("balanced");
  const [detailLevel, setDetailLevel] = useState<"low" | "balanced" | "high">("balanced");
  const [iterationLimit, setIterationLimit] = useState(2);
  const [referenceImageUsage, setReferenceImageUsage] = useState(true);
  const [modelPlan, setModelPlan] = useState<Advanced3DModelPlan | null>(null);
  const [modelPlanError, setModelPlanError] = useState<string | null>(null);

  // Asset Library State
  const [libraryCategory, setLibraryCategory] = useState<AssetCategory | "all">("all");
  const [libraryQuery, setLibraryQuery] = useState("");

  const assetLibrary = useMemo(() => new SmartAssetLibrary(DEFAULT_LIBRARY_INDEX), []);

  const filteredAssets = useMemo(() => {
    return assetLibrary.search({
      keyword: libraryQuery,
      category: libraryCategory === "all" ? undefined : libraryCategory,
    });
  }, [assetLibrary, libraryQuery, libraryCategory]);

  const handleGeneratePlan = () => {
    if (!promptInput.trim()) return;
    const planner = new VisualScenePlanner();
    const plan = planner.planScene(promptInput);
    const enhanced = enhanceVisualPrompt(promptInput);
    setActivePlan(plan);
    setEnhancedPrompt(enhanced);
  };

  const handlePlanModel = () => {
    if (!report || !modelPrompt.trim()) return;
    const tools: ModelToolCapability[] = report.tools
      .filter(
        (tool) =>
          tool.discovered &&
          tool.schemaState === "ok" &&
          (tool.status === "available" || tool.status === "generation_running"),
      )
      .map((tool) => ({
        name: tool.name,
        ...(tool.inputSchema === null ? {} : { inputSchema: tool.inputSchema }),
      }));
    if (liveBlender.data?.state === "connected") {
      tools.push(...liveBlender.data.toolNames.map((name) => ({ name })));
    }

    try {
      let dimensions: [number, number, number] | undefined;
      if (modelDimensions.trim()) {
        const values = modelDimensions.split(",").map((value) => Number(value.trim()));
        const [width, height, depth] = values;
        if (
          values.length !== 3 ||
          width === undefined ||
          height === undefined ||
          depth === undefined
        ) {
          throw new Error("Dimensions must be width, height, depth in studs.");
        }
        dimensions = [width, height, depth];
      }
      const plan = planAdvanced3DModel({
        name: modelPrompt.slice(0, 120),
        prompt: modelPrompt,
        category: modelCategory,
        ...(dimensions === undefined ? {} : { dimensions }),
        ...(modelStyle.trim() ? { style: modelStyle.trim() } : {}),
        preferences: {
          strategy: modelingStrategy,
          assetReuse: assetReusePreference,
          geometryQuality,
          detailLevel,
          iterationLimit,
          referenceImageUsage,
        },
        tools,
        libraryEntries: assetLibrary.getAllEntries(),
      });
      setModelPlan(plan);
      setModelPlanError(null);
    } catch (cause) {
      setModelPlan(null);
      setModelPlanError(
        cause instanceof Error ? cause.message : "The model plan could not be created.",
      );
    }
  };

  const grouped = useMemo(() => {
    if (!report) return [];
    return report.categories
      .map((category) => ({
        ...category,
        tools: report.tools.filter((tool) => tool.category === category.id),
      }))
      .filter((group) => group.tools.length > 0);
  }, [report]);

  if (isPending) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
        Discovering Studio MCP capabilities…
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-md rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center">
          <AlertTriangle aria-hidden="true" size={18} className="mx-auto text-destructive" />
          <p className="mt-2 text-sm font-medium">Could not inspect Visual Intelligence</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {error instanceof Error ? error.message : "The capability report is unavailable."}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs font-medium text-background hover:opacity-90"
          >
            <RefreshCw aria-hidden="true" size={12} />
            Try again
          </button>
        </div>
      </div>
    );
  }

  const usableTools = report.tools.filter(
    (tool) =>
      tool.discovered && (tool.status === "available" || tool.status === "generation_running"),
  ).length;
  const discoveredTools = report.tools.filter((tool) => tool.discovered).length;
  const runningGenerationCalls = report.generationJobs.filter((job) => job.status === "running");
  const erroredTools = report.tools.filter((tool) => tool.lastError);
  const usableStudioToolNames = new Set(
    report.tools
      .filter((tool) => tool.status === "available" || tool.status === "generation_running")
      .map((tool) => tool.name),
  );
  const qualityReviewTools = [
    "search_game_tree",
    "inspect_instance",
    "get_studio_state",
    "screen_capture",
    "get_console_output",
    "start_stop_play",
  ];
  const availableQualityReviewTools = qualityReviewTools.filter((name) =>
    usableStudioToolNames.has(name),
  );
  const connectedSelectedStudio = selectedStudio
    ? report.studios.find((studio) => studio.key === selectedStudio.key)
    : undefined;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="text-amber-500" size={18} />
            <h2 className="text-lg font-medium">Visual Intelligence Engine</h2>
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Live MCP capability discovery, AI visual planning, and a verified local asset index.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
        >
          <RefreshCw aria-hidden="true" size={12} className={isFetching ? "animate-spin" : ""} />
          Refresh Capabilities
        </button>
      </header>

      {/* Top Status Banner */}
      <section className="rounded-lg border border-border/70 p-4 bg-card">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Studio MCP</p>
            <p className="mt-1 flex items-center gap-1.5 text-sm font-medium">
              {report.studioMcp === "connected" ? (
                <CheckCircle2 aria-hidden="true" size={13} className="text-emerald-600" />
              ) : (
                <XCircle aria-hidden="true" size={13} className="text-muted-foreground" />
              )}
              {MCP_STATE_LABELS[report.studioMcp]}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Selected Studio
            </p>
            <p className="mt-1 truncate text-sm font-medium">
              {connectedSelectedStudio?.label ?? "None selected"}
            </p>
            {connectedSelectedStudio ? (
              <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
                {connectedSelectedStudio.key}
              </p>
            ) : selectedStudio ? (
              <p className="mt-0.5 truncate text-[10px] text-amber-600 dark:text-amber-400">
                The selected instance is not currently connected.
              </p>
            ) : (
              <p className="mt-0.5 text-[10px] text-muted-foreground">
                Select a Studio in the chat toolbar.
              </p>
            )}
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Available MCP Tools
            </p>
            <p className="mt-1 text-sm font-medium tabular-nums">{usableTools}</p>
            <p className="mt-0.5 text-[10px] text-muted-foreground">
              of {discoveredTools} discovered
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Active Generation Calls
            </p>
            <p className="mt-1 text-sm font-medium tabular-nums">
              {runningGenerationCalls.length} running
            </p>
          </div>
        </div>
        {report.studiosError ? (
          <p className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
            Studio list unavailable: {report.studiosError}
          </p>
        ) : null}
        {report.toolsError ? (
          <p className="mt-3 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-700 dark:text-red-300">
            Tool discovery failed: {report.toolsError}
          </p>
        ) : null}
      </section>

      <section
        className="space-y-3 rounded-lg border border-border/70 bg-card p-4"
        aria-label="Live Blender MCP connection"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-medium">Live Blender MCP</h3>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
              Connect to the running Blender add-on to inspect and model in its active document.
              BloxBot launches the installed MCP server in offline mode, enables its safe-code
              checks, and disables that server's telemetry. The Blender add-on's separate telemetry
              consent remains under your control; BloxBot never installs it or starts Blender for
              you.
            </p>
            <p className="mt-1 text-xs text-muted-foreground" aria-live="polite">
              {liveBlender.data?.message ?? "Checking live Blender connection…"}
            </p>
            {connectBlender.error || disconnectBlender.error ? (
              <p role="alert" className="mt-1 text-xs text-destructive">
                {(connectBlender.error ?? disconnectBlender.error)?.message}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent disabled:opacity-50"
            onClick={() =>
              liveBlender.data?.state === "connected"
                ? disconnectBlender.mutate()
                : connectBlender.mutate()
            }
            disabled={connectBlender.isPending || disconnectBlender.isPending}
          >
            {connectBlender.isPending || disconnectBlender.isPending
              ? "Working…"
              : liveBlender.data?.state === "connected"
                ? "Disconnect"
                : "Connect"}
          </button>
        </div>
        {liveBlender.data?.state !== "connected" ? (
          <p className="text-[11px] leading-5 text-muted-foreground">
            Requires the community MCP for Blender package and its Blender add-on to be installed
            and running. BloxBot will not download packages.{" "}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={() => openBlenderSetup.mutate()}
            >
              Setup instructions
            </button>
          </p>
        ) : null}
        {liveBlender.error || openBlenderSetup.error ? (
          <p role="alert" className="text-xs text-destructive">
            {(liveBlender.error ?? openBlenderSetup.error)?.message}
          </p>
        ) : null}
      </section>

      <section
        className="space-y-3 rounded-lg border border-border/70 bg-card p-4"
        aria-label="Unified game production and quality workflow"
      >
        <div className="flex items-center gap-2">
          <Compass aria-hidden="true" size={15} className="text-primary" />
          <h3 className="text-sm font-medium">Unified Game Production Workflow</h3>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          The BloxBot OpenCode broker exposes a planning-only coordinator that combines scene and
          animation/VFX/audio/UI plans. It does not execute generation or claim a successful
          playtest. The agent then works through the live Studio schemas and the existing Luau
          workflow.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-md border border-border/60 p-2.5">
            <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Quality profiles
            </p>
            <p className="mt-1 text-xs font-medium">LOW · BALANCED · HIGH · ULTRA</p>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
              Profile targets guide generated-section budgets; they are heuristics, not Roblox
              platform limits.
            </p>
          </div>
          <div className="rounded-md border border-border/60 p-2.5">
            <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Read-only performance probe
            </p>
            <p className="mt-1 text-xs font-medium">
              {usableStudioToolNames.has("execute_luau")
                ? "Luau execution is available; probe still validates its live schema."
                : "Unavailable until execute_luau is advertised."}
            </p>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
              Measures instance/effect/script-container counts when supported. Triangle counts, draw
              calls, texture dimensions, and active connections are not inferred.
            </p>
          </div>
          <div className="rounded-md border border-border/60 p-2.5 sm:col-span-2">
            <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Live visual QA tools
            </p>
            <p className="mt-1 text-xs font-medium">
              {availableQualityReviewTools.length} of {qualityReviewTools.length} listed checks
              available
            </p>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
              {availableQualityReviewTools.length > 0
                ? availableQualityReviewTools.join(", ")
                : "No hierarchy, screenshot, playtest, or console inspection tool is currently available."}
              . Visual and runtime checks remain unverified until the agent runs them against the
              selected Studio.
            </p>
          </div>
        </div>
      </section>

      <section
        className="space-y-4 rounded-lg border border-border/70 bg-card p-4"
        aria-label="Advanced 3D modeling planner"
      >
        <div className="flex items-center gap-2">
          <Boxes aria-hidden="true" size={15} className="text-primary" />
          <h3 className="text-sm font-medium">Advanced 3D Modeling Planner</h3>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          Analyze a model before generating it. The preview uses schema-valid Studio tools and
          dynamically discovered Blender tool names; it does not call either tool or verify
          geometry.
        </p>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium">Model request</span>
          <textarea
            value={modelPrompt}
            onChange={(event) => setModelPrompt(event.target.value)}
            rows={2}
            maxLength={4000}
            className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Dimensions in studs (width, height, depth)</span>
            <input
              value={modelDimensions}
              onChange={(event) => setModelDimensions(event.target.value)}
              placeholder="Leave blank to use a labeled estimate"
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Style</span>
            <input
              value={modelStyle}
              onChange={(event) => setModelStyle(event.target.value)}
              maxLength={120}
              placeholder="e.g. modern European"
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            />
          </label>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Object category</span>
            <select
              value={modelCategory}
              onChange={(event) => setModelCategory(event.target.value as ModelCategory | "auto")}
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            >
              {[
                "auto",
                "building",
                "vehicle",
                "furniture",
                "vegetation",
                "character",
                "environment",
                "modular_component",
                "technical_part",
                "surface_material",
                "prop",
              ].map((value) => (
                <option key={value} value={value}>
                  {value.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Modeling strategy</span>
            <select
              value={modelingStrategy}
              onChange={(event) =>
                setModelingStrategy(event.target.value as "auto" | ModelingStrategy)
              }
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            >
              <option value="auto">Automatic</option>
              {MODELING_STRATEGIES.map((strategy) => (
                <option key={strategy} value={strategy}>
                  {strategy.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Asset reuse preference</span>
            <select
              value={assetReusePreference}
              onChange={(event) =>
                setAssetReusePreference(event.target.value as AssetReusePreference)
              }
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            >
              <option value="prefer">Prefer suitable existing assets</option>
              <option value="balanced">Balanced</option>
              <option value="avoid">Prefer custom modeling</option>
            </select>
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Geometry quality</span>
            <select
              value={geometryQuality}
              onChange={(event) => setGeometryQuality(event.target.value as GeometryQuality)}
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            >
              <option value="performance">Performance-focused</option>
              <option value="balanced">Balanced</option>
              <option value="high">High detail</option>
            </select>
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Detail level</span>
            <select
              value={detailLevel}
              onChange={(event) =>
                setDetailLevel(event.target.value as "low" | "balanced" | "high")
              }
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            >
              <option value="low">Low</option>
              <option value="balanced">Balanced</option>
              <option value="high">High</option>
            </select>
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="block font-medium">Refinement limit (0–3)</span>
            <input
              type="number"
              min={0}
              max={3}
              value={iterationLimit}
              onChange={(event) =>
                setIterationLimit(Math.max(0, Math.min(3, Number(event.target.value))))
              }
              className="w-full rounded-md border border-input bg-background px-2 py-1.5"
            />
          </label>
        </div>
        <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={referenceImageUsage}
            onChange={(event) => setReferenceImageUsage(event.target.checked)}
            className="accent-primary"
          />
          Use supplied reference images only when the selected tool's live schema supports them
        </label>
        <button
          type="button"
          onClick={handlePlanModel}
          className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
        >
          Analyze Model
        </button>
        {modelPlanError ? (
          <p role="alert" className="text-xs text-destructive">
            {modelPlanError}
          </p>
        ) : null}
        {modelPlan ? (
          <div className="space-y-3 rounded-md border border-border/60 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold">
                {modelPlan.model.category.replace(/_/g, " ")} · {modelPlan.model.complexity} ·{" "}
                {modelPlan.model.dimensionsStuds.join(" × ")} studs (
                {modelPlan.model.dimensionSource})
              </p>
              <span className="rounded border border-border px-2 py-0.5 text-[10px]">
                {modelPlan.selectedStrategy?.replace(/_/g, " ") ?? "No supported route"}
              </span>
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Strategy evaluation
              </p>
              <ul className="mt-1 grid gap-1 sm:grid-cols-2">
                {modelPlan.strategyCandidates.map((candidate) => (
                  <li
                    key={candidate.strategy}
                    className="rounded border border-border/50 p-2 text-[10px]"
                  >
                    <div className="flex justify-between gap-2">
                      <span className="font-medium">{candidate.strategy.replace(/_/g, " ")}</span>
                      <span>{candidate.available ? `${candidate.score}/100` : "Unavailable"}</span>
                    </div>
                    <p className="mt-1 text-muted-foreground">{candidate.rationale}</p>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Components and task dependencies
              </p>
              <ul className="mt-1 space-y-1">
                {modelPlan.assembly.components.map((component) => (
                  <li
                    key={component.id}
                    className="rounded border border-border/50 px-2 py-1.5 text-[10px]"
                  >
                    <span className="font-medium">{component.name}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {component.dimensionsStuds.join(" × ")} studs · {component.purpose}
                    </span>
                  </li>
                ))}
              </ul>
              <ol className="mt-2 grid gap-1 sm:grid-cols-2">
                {modelPlan.assembly.tasks.map((task) => (
                  <li key={task.id} className="text-[10px] text-muted-foreground">
                    {task.title}: {task.status.replace(/_/g, " ")}
                    {task.dependencies.length > 0 ? ` · after ${task.dependencies.join(", ")}` : ""}
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-[10px] text-muted-foreground">
                Ready now: {modelPlan.assembly.initialReadiness.readyTaskIds.join(", ") || "none"} ·{" "}
                write concurrency capped at {modelPlan.assembly.dependencyGraph.concurrencyLimit}
              </p>
            </div>
            <p className="text-[10px] text-amber-700 dark:text-amber-300">
              Geometry, materials, spatial alignment, and visual QA remain uninspected until actual
              Blender/Studio results are returned.
              {modelPlan.validation.note ? ` ${modelPlan.validation.note}` : ""}
            </p>
          </div>
        ) : null}
      </section>

      {/* Visual Planner & Prompt Intelligence Section */}
      <section className="rounded-lg border border-border/70 p-4 bg-card space-y-4">
        <div className="flex items-center gap-2">
          <Compass className="text-primary" size={16} />
          <h3 className="text-sm font-medium">AI Visual Scene Planner & Prompt Intelligence</h3>
        </div>
        <p className="text-xs text-muted-foreground">
          Preview a local scene draft and enhanced prompt. This preview does not inspect live Studio
          tools or execute changes; chat-time recommendations use the tools Studio actually
          advertises.
        </p>
        <div className="flex gap-2">
          <input
            type="text"
            value={promptInput}
            onChange={(e) => setPromptInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleGeneratePlan()}
            placeholder="e.g. Modern gas station on highway with convenience store and neon signage"
            className="flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
          <button
            type="button"
            onClick={handleGeneratePlan}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            Plan Visual Scene
          </button>
        </div>

        {activePlan ? (
          <div className="space-y-3 rounded-md border border-border/60 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2">
              <div>
                <span className="text-xs font-semibold">{activePlan.title}</span>
                <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground uppercase">
                  {activePlan.realismLevel}
                </span>
              </div>
              <div className="text-[11px] text-muted-foreground">
                Score:{" "}
                <strong className="text-foreground">
                  {activePlan.qualityReport.overallScore}/100
                </strong>{" "}
                | Est. Tris:{" "}
                <strong className="text-foreground">
                  {activePlan.qualityReport.performanceBudgets.estimatedTriangles.toLocaleString()}
                </strong>
              </div>
            </div>

            {enhancedPrompt ? (
              <div>
                <p className="text-[10px] font-semibold uppercase text-muted-foreground">
                  Enhanced Prompt
                </p>
                <p className="mt-1 rounded bg-background p-2 text-xs font-mono leading-relaxed text-foreground border border-border/40">
                  {enhancedPrompt.enhancedPrompt}
                </p>
              </div>
            ) : null}

            <div>
              <p className="text-[10px] font-semibold uppercase text-muted-foreground mb-1.5">
                Asset Decision Routing
              </p>
              <div className="space-y-1.5">
                {activePlan.assetRequests.map((req) => {
                  const badge = STRATEGY_LABELS[req.strategy] ?? {
                    label: req.strategy,
                    badgeClass: "border-border bg-muted text-muted-foreground",
                  };
                  return (
                    <div
                      key={req.id}
                      className="flex items-start justify-between gap-2 rounded border border-border/50 bg-background px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <span className="text-xs font-medium">{req.name}</span>
                        <p className="text-[10px] text-muted-foreground leading-3 mt-0.5">
                          {req.strategyReason}
                        </p>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.badgeClass}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* Smart Local Asset Library Section */}
      <section className="rounded-lg border border-border/70 p-4 bg-card space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Boxes className="text-emerald-500" size={16} />
            <h3 className="text-sm font-medium">Verified Local Asset Library</h3>
          </div>
          <span className="text-xs text-muted-foreground">
            {filteredAssets.length} verified asset(s)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2 text-muted-foreground" size={12} />
            <input
              type="text"
              value={libraryQuery}
              onChange={(e) => setLibraryQuery(e.target.value)}
              placeholder="Search verified local assets..."
              className="w-full rounded-md border border-input bg-background pl-7 pr-3 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
          <div className="flex gap-1 overflow-x-auto pb-1 text-[11px]">
            {(["all", "materials", "roads", "nature", "props"] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setLibraryCategory(cat)}
                className={`rounded px-2 py-0.5 transition-colors ${
                  libraryCategory === cat
                    ? "bg-foreground text-background font-medium"
                    : "bg-muted text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {cat.charAt(0).toUpperCase() + cat.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {filteredAssets.map((asset) => (
            <div
              key={asset.id}
              className="rounded-lg border border-border/60 bg-background p-2.5 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-1">
                  <h4 className="text-xs font-medium truncate">{asset.name}</h4>
                  <span className="shrink-0 rounded bg-emerald-500/10 px-1 py-0.2 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
                    {asset.license.type}
                  </span>
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground line-clamp-2 leading-relaxed">
                  {asset.description}
                </p>
              </div>
              <div className="mt-2.5 pt-2 border-t border-border/40 flex items-center justify-between text-[10px] text-muted-foreground">
                <span className="uppercase font-mono">{asset.fileFormat}</span>
                <span>{asset.license.author}</span>
              </div>
            </div>
          ))}
          {filteredAssets.length === 0 ? (
            <p className="col-span-full rounded-md border border-dashed border-border/70 p-3 text-xs text-muted-foreground">
              No assets with verified local files, provenance, and license metadata are indexed.
              Search available assets through Studio MCP when working on a scene.
            </p>
          ) : null}
        </div>
      </section>

      {/* Capability Availability Grid */}
      <section>
        <h3 className="mb-2 text-xs font-medium text-muted-foreground">Capability Availability</h3>
        <ul className="grid gap-2 sm:grid-cols-2">
          {FEATURES.map((feature) => {
            const { status, detail } = featureStatus(feature, report);
            const Icon = feature.icon;
            return (
              <li key={feature.id} className="rounded-lg border border-border/70 p-3 bg-card">
                <div className="flex items-center gap-2">
                  <Icon aria-hidden="true" size={14} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">
                    {feature.label}
                  </span>
                  <FeatureBadge status={status} />
                </div>
                {detail ? (
                  <p className="mt-1.5 text-[10px] leading-4 text-muted-foreground">{detail}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Generation Tool Activity Section */}
      {report.generationJobs.length > 0 ? (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Clock3 aria-hidden="true" size={12} />
            Generation MCP Activity
          </h3>
          <p className="mb-2 text-[10px] leading-4 text-muted-foreground">
            This reflects live MCP calls only; asynchronous Studio job handles are not tracked.
          </p>
          <ul className="space-y-1.5">
            {report.generationJobs.slice(0, 8).map((job) => (
              <li
                key={job.id}
                className="flex items-center gap-2 rounded-md border border-border/60 bg-card px-2.5 py-1.5 text-[11px]"
              >
                <code className="min-w-0 flex-1 truncate font-medium">{job.tool}</code>
                {job.status === "running" ? (
                  <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" />
                    Call running
                  </span>
                ) : job.status === "failed" ? (
                  <span className="text-red-600 dark:text-red-400">Call failed</span>
                ) : (
                  <span className="text-muted-foreground">Call completed</span>
                )}
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {new Date(job.startedAt).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Diagnostics Section */}
      {erroredTools.length > 0 ? (
        <section>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Diagnostics</h3>
          <ul className="space-y-1">
            {erroredTools.slice(0, 6).map((tool) => (
              <li
                key={tool.name}
                className="rounded-md border border-red-500/20 bg-red-500/5 px-2.5 py-1.5"
              >
                <code className="text-[11px] font-medium">{tool.name}</code>
                <p className="mt-0.5 break-words text-[10px] leading-4 text-red-600 dark:text-red-400">
                  {tool.lastError}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Discovered MCP Capabilities Category List */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-medium text-muted-foreground">MCP Capabilities</h3>
          <button
            type="button"
            onClick={() => setShowAllTools((value) => !value)}
            className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {showAllTools ? "Collapse all" : "Expand all"}
          </button>
        </div>
        <div className="space-y-1.5">
          {grouped.map((group) => (
            <CategoryGroup
              key={group.id}
              label={`${group.label} (${group.usable}/${group.total})`}
              tools={group.tools}
              defaultOpen={showAllTools || group.usable > 0}
            />
          ))}
        </div>
        <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
          Discovered {new Date(report.discoveredAt).toLocaleTimeString()}. Required arguments are
          marked with *. Catalog entries Studio didn't advertise are never shown as usable.
        </p>
      </section>
    </div>
  );
}
