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
  type AssetCategory,
  DEFAULT_LIBRARY_INDEX,
  type EnhancedPrompt,
  enhanceVisualPrompt,
  SmartAssetLibrary,
  type VisualScenePlan,
  VisualScenePlanner,
} from "@/lib/visualEngine";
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
    label: "Blender bridge",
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
      {tool.schemaState === "malformed" ? (
        <p className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
          Studio sent a malformed input schema for this tool.
        </p>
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
};

export default function VisualIntelligenceTab() {
  const { data: report, isPending, isFetching, error, refetch } = useVisualEngine();
  const [showAllTools, setShowAllTools] = useState(false);

  // Visual Scene Planning & Prompt Enhancement Interactive State
  const [promptInput, setPromptInput] = useState(
    "Realistic European cobblestone street with brick apartments and cafe",
  );
  const [activePlan, setActivePlan] = useState<VisualScenePlan | null>(null);
  const [enhancedPrompt, setEnhancedPrompt] = useState<EnhancedPrompt | null>(null);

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
    (tool) => tool.status === "available" || tool.status === "generation_running",
  ).length;
  const runningJobs = report.generationJobs.filter((job) => job.status === "running");
  const erroredTools = report.tools.filter((tool) => tool.lastError);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="text-amber-500" size={18} />
            <h2 className="text-lg font-medium">Visual Intelligence Engine</h2>
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Dynamic capability discovery, AI visual planning, 4-tier asset decision routing, and CC0
            smart asset library.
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
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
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
              Connected Studio
            </p>
            <p className="mt-1 text-sm font-medium tabular-nums">
              {report.studios.length} instance(s)
            </p>
            {report.studios.length > 0 ? (
              <p
                className="mt-0.5 truncate text-[10px] text-muted-foreground"
                title={report.studios.map((s) => `${s.label} (${s.key})`).join(", ")}
              >
                {report.studios.map((s) => `${s.label} (${s.key})`).join(", ")}
              </p>
            ) : null}
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              MCP Tools Usable
            </p>
            <p className="mt-1 text-sm font-medium tabular-nums">
              {usableTools}/{report.tools.length}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Active Generation Jobs
            </p>
            <p className="mt-1 text-sm font-medium tabular-nums">{runningJobs.length} running</p>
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

      {/* Visual Planner & Prompt Intelligence Section */}
      <section className="rounded-lg border border-border/70 p-4 bg-card space-y-4">
        <div className="flex items-center gap-2">
          <Compass className="text-primary" size={16} />
          <h3 className="text-sm font-medium">AI Visual Scene Planner & Prompt Intelligence</h3>
        </div>
        <p className="text-xs text-muted-foreground">
          Enter an environment or building description to preview the structured scene production
          plan, enhanced generation prompt, and 4-tier asset decision routing.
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
            <h3 className="text-sm font-medium">Smart CC0 Asset Library</h3>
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
              placeholder="Search local CC0 assets & materials..."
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

      {/* Generation Jobs Section */}
      {report.generationJobs.length > 0 ? (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Clock3 aria-hidden="true" size={12} />
            Generation Jobs
          </h3>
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
                    Running
                  </span>
                ) : job.status === "failed" ? (
                  <span className="text-red-600 dark:text-red-400">Failed</span>
                ) : (
                  <span className="text-muted-foreground">Done</span>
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
