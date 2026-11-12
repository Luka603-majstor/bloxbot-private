import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Cpu, RefreshCw, Square, Workflow } from "lucide-react";
import { useState } from "react";
import { BlenderModelPreview } from "@/components/BlenderModelPreview";
import { ADAPTIVE_AGENTS } from "@/lib/adaptiveAgents";
import {
  BLENDER_ASSET_PROFILES,
  BLENDER_PROFILE_FLOORS,
  BLENDER_PROP_PROFILES,
  type BlenderAssetProfile,
} from "@/lib/blenderAssetProfiles";
import { desktop } from "@/lib/desktop";
import type { AdaptiveSystemReport } from "@/types/adaptive";
import type { AssetRecord, AssetTask, WorldArea } from "@/types/desktop";

const taskKinds = [
  ["mesh.city", "Procedural city mesh"],
  ["world.plan", "World blueprint (connected layout)"],
  ["mesh.cube", "Procedural cube mesh"],
  ["texture.pbr", "Procedural PBR textures"],
  ["audio.tone", "Procedural WAV tone"],
  ["audio.normalize", "Normalize imported WAV"],
  ["audio.stable", "Stable Audio Open (local model)"],
  ["audio.audacity", "Audacity trim and normalize"],
  ["text.generate", "Generate text with local Ollama"],
  ["luau.module", "Luau module scaffold"],
  ["qa.static", "Static asset and Luau QA"],
  ["performance.report", "Local performance report"],
  ["blender.mesh", "Blender primitive or vehicle mesh"],
  ["blender.asset", "Profile-based Blender asset"],
  ["triposr.image_to_3d", "TripoSR image to 3D"],
  ["material_maker.export", "Material Maker .ptex export"],
  ["orchestration.city", "Coordinated city task"],
] as const;

type BlenderFormat = "glb" | "fbx" | "both";
function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** unit).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function taskParameters(
  kind: string,
  prompt: string,
  blenderShape: string,
  blenderFormat: BlenderFormat,
  blenderAsset: Record<string, unknown>,
  assetId: string,
  audioDuration: number,
  worldTheme: string,
  worldGrid: number,
  worldSpacing: number,
  worldSeed: number,
): Record<string, unknown> {
  switch (kind) {
    case "mesh.city":
      return { grid: 3, spacing: 16 };
    case "world.plan":
      return {
        theme: worldTheme,
        grid: worldGrid,
        spacing: worldSpacing,
        seed: worldSeed,
      };
    case "mesh.cube":
      return { size: 2 };
    case "texture.pbr":
      return { resolution: 128, seed: 7 };
    case "audio.tone":
      return { frequency: 440, duration: 1, volume: 0.15 };
    case "asset.validate":
      return {};
    case "audio.normalize":
      return { asset_id: assetId, peak: 0.9 };
    case "audio.stable":
      return { prompt, duration: audioDuration };
    case "audio.audacity":
      return { asset_id: assetId, start: 0, end: 10, peak: 0.9 };
    case "text.generate":
      return { prompt };
    case "qa.static":
      return { asset_ids: [] };
    case "orchestration.city":
      return { grid: 3, spacing: 16, resolution: 128 };
    case "blender.mesh":
      return {
        shape: blenderShape,
        size: blenderShape === "electric_bike" ? 2.7 : blenderShape === "scooter" ? 2 : 2,
        format: blenderFormat,
      };
    case "blender.asset":
      return blenderAsset;
    case "triposr.image_to_3d":
    case "material_maker.export":
      return { asset_id: assetId };
    case "luau.module":
      return { template: "empty" };
    default:
      return {};
  }
}

function ErrorMessage({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="mt-2 text-sm text-destructive">
      {message}
    </p>
  ) : null;
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function TaskRow({
  task,
  onCancel,
  cancelling,
}: {
  task: AssetTask;
  onCancel: (taskId: string) => void;
  cancelling: boolean;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [modelPreviewOpen, setModelPreviewOpen] = useState(false);
  const result = recordValue(task.result);
  const previewAsset = recordValue(result?.preview_asset);
  const modelAsset = recordValue(result?.asset);
  const previewAssetId =
    typeof previewAsset?.id === "string" && /^[a-f0-9]{32}$/.test(previewAsset.id)
      ? previewAsset.id
      : null;
  const modelAssetId =
    typeof modelAsset?.id === "string" &&
    /^[a-f0-9]{32}$/.test(modelAsset.id) &&
    (modelAsset.media_type === "model/gltf-binary" ||
      (typeof modelAsset.file_name === "string" &&
        modelAsset.file_name.toLowerCase().endsWith(".glb")))
      ? modelAsset.id
      : null;
  const preview = useQuery({
    queryKey: ["asset-manager-preview", previewAssetId],
    queryFn: async () => {
      if (!previewAssetId) throw new Error("The generated preview reference is invalid.");
      return desktop.getManagedAssetPreview(previewAssetId);
    },
    enabled: previewOpen && previewAssetId !== null,
    staleTime: 5 * 60_000,
  });
  const modelPreview = useQuery({
    queryKey: ["asset-manager-model-preview", modelAssetId],
    queryFn: async () => {
      if (!modelAssetId) throw new Error("The generated GLB reference is invalid.");
      return desktop.getManagedAssetModel(modelAssetId);
    },
    enabled: modelPreviewOpen && modelAssetId !== null,
    staleTime: 5 * 60_000,
  });

  return (
    <li className="rounded-md border p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{task.name}</p>
          <p className="text-xs text-muted-foreground">
            {task.kind} · {task.status} · {Math.round(task.progress * 100)}%
            {task.route ? ` · ${task.route}` : ""}
            {task.agent_id ? ` · ${task.agent_id}` : ""}
            {task.depends_on.length ? ` · waits for ${task.depends_on.length} task(s)` : ""}
          </p>
        </div>
        {task.status === "queued" || task.status === "running" ? (
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"
            onClick={() => onCancel(task.id)}
            disabled={cancelling}
            aria-label={`Cancel ${task.name}`}
          >
            <Square size={12} aria-hidden="true" />
            Cancel
          </button>
        ) : null}
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{task.error || task.message}</p>
      {modelAssetId ? (
        <details
          className="mt-2"
          onToggle={(event) => setModelPreviewOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Interactive 3D preview
          </summary>
          {modelPreview.isLoading ? (
            <p className="mt-2 text-xs text-muted-foreground">Loading validated GLB…</p>
          ) : modelPreview.data ? (
            <BlenderModelPreview bytes={modelPreview.data} name={task.name} />
          ) : null}
          <ErrorMessage message={modelPreview.error?.message} />
        </details>
      ) : null}
      {previewAssetId ? (
        <details className="mt-2" onToggle={(event) => setPreviewOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-xs text-muted-foreground">Visual preview</summary>
          {preview.isLoading ? (
            <p className="mt-2 text-xs text-muted-foreground">Loading generated preview…</p>
          ) : preview.data ? (
            <img
              className="mt-2 max-h-80 w-full rounded border bg-muted object-contain"
              src={preview.data}
              alt={`Blender preview for ${task.name}`}
              loading="lazy"
            />
          ) : null}
          <ErrorMessage message={preview.error?.message} />
        </details>
      ) : null}
      {task.result !== null ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">Task result</summary>
          <pre className="mt-2 max-h-48 overflow-auto rounded bg-muted p-2 text-xs">
            {JSON.stringify(task.result, null, 2)}
          </pre>
        </details>
      ) : null}
    </li>
  );
}

function AssetHistory({ asset }: { asset: AssetRecord }) {
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: ["asset-manager-asset-history", asset.id],
    queryFn: () => desktop.getAssetHistory(asset.id),
    enabled: open,
  });
  return (
    <details className="mt-2" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-muted-foreground">Version history</summary>
      {history.isLoading ? (
        <p className="mt-2 text-xs text-muted-foreground">Loading versions…</p>
      ) : history.data?.length ? (
        <ul className="mt-2 space-y-1">
          {history.data.map((version) => (
            <li key={version.version} className="text-xs text-muted-foreground">
              v{version.version} · {version.file_name} · {formatBytes(version.size_bytes)} ·{" "}
              {new Date(version.created_at).toLocaleString()}
            </li>
          ))}
        </ul>
      ) : null}
      <ErrorMessage message={history.error?.message} />
    </details>
  );
}

function WorldAreaRow({ area }: { area: WorldArea }) {
  const [open, setOpen] = useState(false);
  const details = useQuery({
    queryKey: ["asset-manager-world-area", area.area_key],
    queryFn: () => desktop.getWorldArea(area.area_key),
    enabled: open && area.status === "planned",
  });
  return (
    <li className="rounded-md bg-muted/40 p-3 text-sm">
      <p className="font-medium">
        {area.name} · {area.theme} · {area.status}
      </p>
      <p className="text-xs text-muted-foreground">
        {area.area_key}
        {area.blockout_asset_id ? ` · blockout ${area.blockout_asset_id}` : ""}
        {area.blueprint_asset_id ? ` · blueprint ${area.blueprint_asset_id}` : ""}
      </p>
      {area.error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {area.error}
        </p>
      ) : null}
      {area.status === "planned" ? (
        <details className="mt-2" onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Inspect saved blueprint
          </summary>
          {details.isLoading ? (
            <p className="mt-2 text-xs text-muted-foreground">Loading saved blueprint…</p>
          ) : details.data?.blueprint ? (
            <pre className="mt-2 max-h-64 overflow-auto rounded bg-background p-2 text-xs">
              {JSON.stringify(details.data.blueprint, null, 2)}
            </pre>
          ) : null}
          <ErrorMessage message={details.error?.message} />
        </details>
      ) : null}
    </li>
  );
}

function AdaptiveSystemTab() {
  const queryClient = useQueryClient();
  const [taskName, setTaskName] = useState("BloxBot asset");
  const [taskKind, setTaskKind] = useState<string>("mesh.city");
  const [taskPrompt, setTaskPrompt] = useState("Suggest a compact Roblox city layout.");
  const [blenderShape, setBlenderShape] = useState("electric_bike");
  const [blenderFormat, setBlenderFormat] = useState<BlenderFormat>("both");
  const [blenderAssetProfile, setBlenderAssetProfile] =
    useState<BlenderAssetProfile>("european_house");
  const [blenderAssetStyle, setBlenderAssetStyle] = useState("european");
  const [blenderAssetWidth, setBlenderAssetWidth] = useState(18);
  const [blenderAssetHeight, setBlenderAssetHeight] = useState(12);
  const [blenderAssetDepth, setBlenderAssetDepth] = useState(14);
  const [blenderAssetFloors, setBlenderAssetFloors] = useState(2);
  const [selectedAssetId, setSelectedAssetId] = useState("");
  const [audioDuration, setAudioDuration] = useState(4);
  const [agentDependsOn, setAgentDependsOn] = useState<string[]>([]);
  const [worldTheme, setWorldTheme] = useState("european_residential");
  const [worldGrid, setWorldGrid] = useState(5);
  const [worldSpacing, setWorldSpacing] = useState(48);
  const [worldSeed, setWorldSeed] = useState(7);
  const [studioId, setStudioId] = useState("");
  const [agentId, setAgentId] = useState<string>("world-ai");
  const [audioAgentOutput, setAudioAgentOutput] = useState<"tone" | "module">("tone");
  const [agentTaskName, setAgentTaskName] = useState("Specialist task");
  const {
    data: report,
    error,
    isLoading,
    isFetching,
    refetch,
  } = useQuery<AdaptiveSystemReport>({
    queryKey: ["adaptive-system-report"],
    queryFn: () => desktop.getAdaptiveSystemReport(),
    staleTime: 60_000,
  });
  const service = useQuery({
    queryKey: ["asset-manager-status"],
    queryFn: () => desktop.getAssetManagerStatus(),
    refetchInterval: 5_000,
  });
  const serviceRunning = service.data?.state === "running";
  const system = useQuery({
    queryKey: ["asset-manager-system"],
    queryFn: () => desktop.getAssetManagerSystem(),
    enabled: serviceRunning,
    refetchInterval: serviceRunning ? 15_000 : false,
  });
  const tasks = useQuery({
    queryKey: ["asset-manager-tasks"],
    queryFn: () => desktop.listAssetTasks(),
    enabled: serviceRunning,
    refetchInterval: serviceRunning ? 1_500 : false,
  });
  const assets = useQuery({
    queryKey: ["asset-manager-assets"],
    queryFn: () => desktop.listManagedAssets(),
    enabled: serviceRunning,
    refetchInterval: serviceRunning ? 10_000 : false,
  });
  const worldAreas = useQuery({
    queryKey: ["asset-manager-world-areas"],
    queryFn: () => desktop.listWorldAreas(),
    enabled: serviceRunning,
    refetchInterval: serviceRunning ? 5_000 : false,
  });
  const studioTargets = useQuery({
    queryKey: ["asset-factory-studio-targets"],
    queryFn: () => desktop.discoverStudioTargets(),
    enabled: false,
  });
  const studioRuntimeTest = useMutation({
    mutationFn: (targetId: string) => desktop.runRobloxRuntimeTest(targetId),
  });
  const refreshLocalData = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["asset-manager-status"] }),
      queryClient.invalidateQueries({ queryKey: ["asset-manager-system"] }),
      queryClient.invalidateQueries({ queryKey: ["asset-manager-tasks"] }),
      queryClient.invalidateQueries({ queryKey: ["asset-manager-assets"] }),
      queryClient.invalidateQueries({ queryKey: ["asset-manager-world-areas"] }),
    ]);
  const start = useMutation({
    mutationFn: () => desktop.startAssetManager(),
    onSuccess: refreshLocalData,
    onError: refreshLocalData,
  });
  const stop = useMutation({
    mutationFn: () => desktop.stopAssetManager(),
    onSuccess: refreshLocalData,
    onError: refreshLocalData,
  });
  const createTask = useMutation({
    mutationFn: () =>
      desktop.createAssetTask({
        kind: taskKind,
        name: taskName,
        parameters: taskParameters(
          taskKind,
          taskPrompt,
          blenderShape,
          blenderFormat,
          {
            profile: blenderAssetProfile,
            style: blenderAssetStyle,
            width: blenderAssetWidth,
            height: blenderAssetHeight,
            depth: blenderAssetDepth,
            floors: blenderAssetFloors,
            format: blenderFormat,
          },
          selectedAssetId,
          audioDuration,
          worldTheme,
          worldGrid,
          worldSpacing,
          worldSeed,
        ),
      }),
    onSuccess: refreshLocalData,
  });
  const createAgentTask = useMutation({
    mutationFn: () =>
      desktop.createAgentTask(agentId, {
        name: agentTaskName,
        input:
          agentId === "3d-ai"
            ? {
                profile: blenderAssetProfile,
                style: blenderAssetStyle,
                width: blenderAssetWidth,
                height: blenderAssetHeight,
                depth: blenderAssetDepth,
                floors: blenderAssetFloors,
                format: blenderFormat,
              }
            : agentId === "audio-ai" && audioAgentOutput === "module"
              ? { template: "audio" }
              : {},
        ...(agentDependsOn.length ? { depends_on: agentDependsOn } : {}),
      }),
    onSuccess: refreshLocalData,
  });
  const blenderDimensionFields = [
    { label: "Width", value: blenderAssetWidth, setValue: setBlenderAssetWidth, min: 4, max: 64 },
    {
      label: "Height",
      value: blenderAssetHeight,
      setValue: setBlenderAssetHeight,
      min: 4,
      max: 80,
    },
    { label: "Depth", value: blenderAssetDepth, setValue: setBlenderAssetDepth, min: 4, max: 64 },
    {
      label: "Floors",
      value: blenderAssetFloors,
      setValue: setBlenderAssetFloors,
      min: 1,
      max: 12,
    },
  ] as const;
  const cancelTask = useMutation({
    mutationFn: (id: string) => desktop.cancelAssetTask(id),
    onSuccess: refreshLocalData,
  });
  const importAsset = useMutation({
    mutationFn: () => desktop.importManagedAsset(),
    onSuccess: refreshLocalData,
  });
  const exportAsset = useMutation({
    mutationFn: (id: string) => desktop.exportManagedAsset(id),
  });

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-5 sm:p-8">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Adaptive AI</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Hardware diagnostics, twelve bounded specialist agents, and an optional local asset
            execution service.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-3 text-sm hover:bg-accent disabled:opacity-50"
        >
          <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} aria-hidden="true" />
          Refresh
        </button>
      </header>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Inspecting this computer…</p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
        >
          Hardware inspection failed: {error.message}
        </p>
      ) : null}

      {report ? (
        <>
          <section className="rounded-lg border p-4">
            <div className="flex items-center gap-2">
              <Cpu size={16} aria-hidden="true" />
              <h3 className="font-medium">
                {report.profile === "low-end"
                  ? "Low-end profile"
                  : report.profile === "high-end"
                    ? "High-end profile"
                    : "Mid-range profile"}
              </h3>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">{report.profileRationale}</p>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">CPU</dt>
                <dd>
                  {report.cpu.model} · {report.cpu.cores} cores · {report.cpu.speedGhz.toFixed(1)}{" "}
                  GHz
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Memory</dt>
                <dd>
                  {formatBytes(report.memory.availableBytes)} available /{" "}
                  {formatBytes(report.memory.totalBytes)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Operating system</dt>
                <dd>{report.os}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Network</dt>
                <dd>
                  {report.networkConnected
                    ? "Network interface connected"
                    : "No active network interface detected"}
                </dd>
              </div>
            </dl>
            <div className="mt-4 space-y-2">
              <h4 className="text-sm font-medium">Graphics</h4>
              {report.gpus.length ? (
                report.gpus.map((gpu) => (
                  <p key={`${gpu.vendor}:${gpu.model}`} className="text-sm text-muted-foreground">
                    {gpu.vendor} {gpu.model}
                    {gpu.vramBytes === null ? "" : ` · ${formatBytes(gpu.vramBytes)} reported VRAM`}
                    {gpu.driverVersion ? ` · driver ${gpu.driverVersion}` : ""}
                  </p>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No discrete or integrated GPU was reported.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Vendor and driver data do not establish CUDA, ROCm, DirectML, or oneAPI support; the
                available acceleration depends on the selected runtime.
              </p>
            </div>
            {report.disks.length ? (
              <div className="mt-4 space-y-1">
                <h4 className="text-sm font-medium">Disk space</h4>
                {report.disks.map((disk) => (
                  <p
                    key={`${disk.mount}:${disk.totalBytes}`}
                    className="text-sm text-muted-foreground"
                  >
                    {disk.mount}: {formatBytes(disk.availableBytes)} free /{" "}
                    {formatBytes(disk.totalBytes)}
                  </p>
                ))}
              </div>
            ) : null}
          </section>

          <section className="rounded-lg border p-4">
            <h3 className="font-medium">Local tools and runtimes</h3>
            <ul className="mt-3 space-y-2">
              {report.runtimes.map((runtime) => (
                <li
                  key={runtime.id}
                  className="flex flex-col gap-0.5 text-sm sm:flex-row sm:justify-between sm:gap-4"
                >
                  <span className="font-medium">{runtime.name}</span>
                  <span className="text-muted-foreground">
                    {runtime.state === "available"
                      ? "Available"
                      : runtime.state === "not-integrated"
                        ? "Not integrated"
                        : "Not detected"}
                    {" · "}
                    {runtime.detail}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-lg border p-4">
            <div className="flex items-center gap-2">
              <Bot size={16} aria-hidden="true" />
              <h3 className="font-medium">Specialist agents ({ADAPTIVE_AGENTS.length})</h3>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              These structured local tasks generate the bounded outputs listed in each agent
              description; they are not independent language-model inference.
            </p>
            <ul className="mt-3 grid gap-3 sm:grid-cols-2">
              {ADAPTIVE_AGENTS.map((agent) => (
                <li key={agent.id} className="rounded-md bg-muted/40 p-3">
                  <p className="text-sm font-medium">{agent.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{agent.responsibilities}</p>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <section className="rounded-lg border p-4">
        <h3 className="text-sm font-medium">Roblox Studio Play test</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Runs a temporary ParticleEmitter and PlayerGui TextButton check in an already-running Play
          session, then removes the fixture. The connected Studio MCP does not expose a local file
          asset-upload operation; publish approved assets through Roblox Studio's Asset Manager.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              const result = await studioTargets.refetch();
              if (result.data) {
                setStudioId(result.data.selectedKey ?? result.data.targets[0]?.key ?? "");
              }
            }}
            disabled={studioTargets.isFetching}
            className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
          >
            {studioTargets.isFetching ? "Checking Studio…" : "Find Studio"}
          </button>
          {studioTargets.data?.targets.length ? (
            <>
              <select
                className="min-w-40 rounded-md border bg-background p-2 text-sm text-foreground"
                value={studioId}
                onChange={(event) => setStudioId(event.target.value)}
              >
                <option value="">Select Studio</option>
                {studioTargets.data.targets.map((target) => (
                  <option key={target.key} value={target.key}>
                    {target.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  studioRuntimeTest.mutate(
                    studioId ||
                      studioTargets.data?.selectedKey ||
                      studioTargets.data?.targets[0]?.key ||
                      "",
                  )
                }
                disabled={
                  studioRuntimeTest.isPending ||
                  !(
                    studioId ||
                    studioTargets.data.selectedKey ||
                    studioTargets.data.targets[0]?.key
                  )
                }
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
              >
                {studioRuntimeTest.isPending ? "Running Play test…" : "Test in Play mode"}
              </button>
            </>
          ) : null}
        </div>
        {studioTargets.data?.targets.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">No connected Studio instances found.</p>
        ) : null}
        {studioRuntimeTest.data?.verified ? (
          <p className="mt-2 text-xs text-muted-foreground">{studioRuntimeTest.data.message}</p>
        ) : null}
        <ErrorMessage message={studioTargets.error?.message} />
        <ErrorMessage message={studioRuntimeTest.error?.message} />
      </section>

      <section className="rounded-lg border p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 font-medium">
              <Workflow size={16} aria-hidden="true" />
              Local Asset Manager
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Loopback-only service. Local procedural generation and caching are free; this service
              has no remote inference providers.
            </p>
          </div>
          {service.data?.state === "running" ? (
            <button
              type="button"
              onClick={() => stop.mutate()}
              disabled={stop.isPending}
              className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
            >
              Stop service
            </button>
          ) : (
            <button
              type="button"
              onClick={() => start.mutate()}
              disabled={start.isPending || service.data?.state === "unsupported"}
              className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
            >
              {start.isPending ? "Starting…" : "Start local service"}
            </button>
          )}
        </div>
        {service.isLoading ? (
          <p className="mt-3 text-sm text-muted-foreground">Checking local service…</p>
        ) : service.data ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {service.data.state.toUpperCase()} · {service.data.message}
          </p>
        ) : null}
        <ErrorMessage message={service.error?.message} />
        <ErrorMessage message={start.error?.message} />
        <ErrorMessage message={stop.error?.message} />
        {serviceRunning && system.data ? (
          <div className="mt-4 grid gap-3 border-t pt-4 text-sm sm:grid-cols-2">
            <p>
              Free-only policy:{" "}
              <span className="font-medium">
                {system.data.free_only && system.data.remote_providers.length === 0
                  ? "Enforced; no remote providers"
                  : "Provider status requires attention"}
              </span>
            </p>
            <p>
              Cache: {system.data.cache.cache_entries} entries · {system.data.cache.cache_hits} hits
            </p>
            <p>
              Local Ollama:{" "}
              {system.data.ollama.available
                ? system.data.ollama.models.map((model) => model.name).join(", ") ||
                  "Available; no models installed"
                : system.data.ollama.reason}
            </p>
            <p>
              ComfyUI:{" "}
              {system.data.comfyui.available
                ? `${system.data.comfyui.models.length} checkpoint(s) detected`
                : system.data.comfyui.reason}
            </p>
            <p>
              Blender:{" "}
              {system.data.blender.available
                ? system.data.blender.version
                : system.data.blender.reason || "Not detected"}
            </p>
            <p>
              Audacity:{" "}
              {system.data.audacity.available
                ? system.data.audacity.path
                : system.data.audacity.reason || "Not detected"}
            </p>
            <p>
              TripoSR:{" "}
              {system.data.triposr.available
                ? system.data.triposr.model
                : system.data.triposr.reason}
            </p>
            <p>
              Material Maker:{" "}
              {system.data.material_maker.available
                ? system.data.material_maker.path
                : system.data.material_maker.reason}
            </p>
            <p>
              Stable Audio Open:{" "}
              {system.data.stable_audio.available
                ? system.data.stable_audio.model
                : system.data.stable_audio.reason}
            </p>
            <p>Asset storage: {formatBytes(system.data.storage.asset_bytes)}</p>
            <p>Disk free: {formatBytes(system.data.storage.free_bytes)}</p>
          </div>
        ) : null}
        <ErrorMessage message={system.error?.message} />

        {serviceRunning ? (
          <>
            <div className="mt-4 grid gap-3 border-t pt-4 md:grid-cols-2">
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  createTask.mutate();
                }}
              >
                <h4 className="text-sm font-medium">Create a local task</h4>
                <label className="block text-xs text-muted-foreground">
                  Task
                  <select
                    className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                    value={taskKind}
                    onChange={(event) => {
                      setTaskKind(event.target.value);
                      setSelectedAssetId("");
                    }}
                  >
                    {taskKinds.map(([kind, label]) => (
                      <option key={kind} value={kind}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs text-muted-foreground">
                  {taskKind === "world.plan" ? "New world area name" : "Asset/task name"}
                  <input
                    className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                    value={taskName}
                    maxLength={64}
                    onChange={(event) => setTaskName(event.target.value)}
                    placeholder={taskKind === "world.plan" ? "e.g. Old Town North" : undefined}
                  />
                </label>
                {taskKind === "world.plan" ? (
                  <>
                    <p className="text-xs text-muted-foreground">
                      Creates a saved, validated design blueprint and low-detail OBJ blockout.
                      Planned areas are protected from overwrite; failed or cancelled areas can be
                      retried with the same name.
                    </p>
                    <label className="block text-xs text-muted-foreground">
                      Environment style
                      <select
                        className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                        value={worldTheme}
                        onChange={(event) => setWorldTheme(event.target.value)}
                      >
                        <option value="european_residential">European residential</option>
                        <option value="european_downtown">European downtown</option>
                        <option value="industrial">Industrial district</option>
                        <option value="village">Village</option>
                        <option value="countryside">Countryside</option>
                      </select>
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      <label className="block text-xs text-muted-foreground">
                        Blocks per side (2–12)
                        <input
                          type="number"
                          min={2}
                          max={12}
                          step={1}
                          value={worldGrid}
                          onChange={(event) => setWorldGrid(Number(event.target.value))}
                          className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                        />
                      </label>
                      <label className="block text-xs text-muted-foreground">
                        Block spacing (48–256)
                        <input
                          type="number"
                          min={48}
                          max={256}
                          step={1}
                          value={worldSpacing}
                          onChange={(event) => setWorldSpacing(Number(event.target.value))}
                          className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                        />
                      </label>
                      <label className="block text-xs text-muted-foreground">
                        Layout seed
                        <input
                          type="number"
                          min={0}
                          max={2147483647}
                          step={1}
                          value={worldSeed}
                          onChange={(event) => setWorldSeed(Number(event.target.value))}
                          className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                        />
                      </label>
                    </div>
                  </>
                ) : null}
                {taskKind === "text.generate" ? (
                  <label className="block text-xs text-muted-foreground">
                    Prompt sent only to a detected local Ollama instance
                    <textarea
                      className="mt-1 block min-h-20 w-full rounded-md border bg-background p-2 text-sm text-foreground"
                      value={taskPrompt}
                      maxLength={4000}
                      onChange={(event) => setTaskPrompt(event.target.value)}
                    />
                  </label>
                ) : null}
                {taskKind === "audio.stable" ? (
                  <>
                    <label className="block text-xs text-muted-foreground">
                      Sound description (local model only)
                      <textarea
                        className="mt-1 block min-h-20 w-full rounded-md border bg-background p-2 text-sm text-foreground"
                        value={taskPrompt}
                        maxLength={1000}
                        onChange={(event) => setTaskPrompt(event.target.value)}
                      />
                    </label>
                    <label className="block text-xs text-muted-foreground">
                      Duration in seconds (1–10)
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={audioDuration}
                        onChange={(event) => setAudioDuration(Number(event.target.value))}
                        className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                      />
                    </label>
                  </>
                ) : null}
                {taskKind === "triposr.image_to_3d" ||
                taskKind === "material_maker.export" ||
                taskKind === "audio.audacity" ||
                taskKind === "audio.normalize" ? (
                  <label className="block text-xs text-muted-foreground">
                    Input asset
                    <select
                      className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                      value={selectedAssetId}
                      onChange={(event) => setSelectedAssetId(event.target.value)}
                    >
                      <option value="">Select an imported asset</option>
                      {(assets.data ?? [])
                        .filter((asset) => {
                          const extension = asset.file_name.toLowerCase().split(".").pop();
                          if (taskKind === "triposr.image_to_3d") {
                            return (
                              extension === "png" || extension === "jpg" || extension === "jpeg"
                            );
                          }
                          if (taskKind === "material_maker.export") return extension === "ptex";
                          return extension === "wav";
                        })
                        .map((asset) => (
                          <option key={asset.id} value={asset.id}>
                            {asset.name} · {asset.file_name}
                          </option>
                        ))}
                    </select>
                  </label>
                ) : null}
                {taskKind === "audio.audacity" ? (
                  <p className="text-xs text-muted-foreground">
                    Requires Audacity to be open with mod-script-pipe enabled. Processing uses a new
                    temporary project and removes its imported track afterward.
                  </p>
                ) : null}
                {taskKind === "blender.mesh" ? (
                  <label className="block text-xs text-muted-foreground">
                    Model
                    <select
                      className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                      value={blenderShape}
                      onChange={(event) => setBlenderShape(event.target.value)}
                    >
                      <option value="electric_bike">Electric bicycle</option>
                      <option value="scooter">Electric scooter</option>
                      <option value="cube">Cube</option>
                      <option value="sphere">Sphere</option>
                      <option value="cylinder">Cylinder</option>
                    </select>
                  </label>
                ) : null}
                {taskKind === "blender.asset" ? (
                  <>
                    <label className="block text-xs text-muted-foreground">
                      Asset profile
                      <select
                        className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                        value={blenderAssetProfile}
                        onChange={(event) => {
                          const profile = event.target.value as BlenderAssetProfile;
                          setBlenderAssetProfile(profile);
                          if (BLENDER_PROP_PROFILES.has(profile)) {
                            setBlenderAssetWidth(4);
                            setBlenderAssetHeight(4);
                            setBlenderAssetDepth(4);
                            setBlenderAssetFloors(1);
                            return;
                          }
                          const floors = BLENDER_PROFILE_FLOORS[profile] ?? 2;
                          setBlenderAssetWidth(18);
                          setBlenderAssetHeight(Math.max(12, floors * 3.2 + 1.5));
                          setBlenderAssetDepth(14);
                          setBlenderAssetFloors(floors);
                        }}
                      >
                        {BLENDER_ASSET_PROFILES.map((profile) => (
                          <option key={profile} value={profile}>
                            {profile.replace(/_/g, " ")}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-xs text-muted-foreground">
                      Architectural style
                      <select
                        className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                        value={blenderAssetStyle}
                        onChange={(event) => setBlenderAssetStyle(event.target.value)}
                      >
                        {["modern", "european", "traditional", "industrial", "urban", "rustic"].map(
                          (style) => (
                            <option key={style} value={style}>
                              {style}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {blenderDimensionFields.map(({ label, value, setValue, min, max }) => (
                        <label key={label} className="block text-xs text-muted-foreground">
                          {label}
                          <input
                            type="number"
                            min={min}
                            max={max}
                            step={label === "Floors" ? 1 : 0.5}
                            value={value}
                            onChange={(event) => setValue(Number(event.target.value))}
                            className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                          />
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Uses fixed, validated Blender templates. Generated files stay local for
                      review; Studio import, upload, and publishing are separate approval steps.
                    </p>
                  </>
                ) : null}
                {taskKind === "blender.mesh" || taskKind === "blender.asset" ? (
                  <label className="block text-xs text-muted-foreground">
                    Export format
                    <select
                      className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                      value={blenderFormat}
                      onChange={(event) => setBlenderFormat(event.target.value as BlenderFormat)}
                    >
                      <option value="both">GLB and FBX</option>
                      <option value="glb">GLB</option>
                      <option value="fbx">FBX</option>
                    </select>
                  </label>
                ) : null}
                {taskKind === "text.generate" && !system.data?.ollama.available ? (
                  <p className="text-xs text-muted-foreground">
                    No local Ollama service is detected; this task will report the local-only
                    failure without contacting a remote provider.
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={
                    createTask.isPending ||
                    !taskName.trim() ||
                    ([
                      "triposr.image_to_3d",
                      "material_maker.export",
                      "audio.audacity",
                      "audio.normalize",
                    ].includes(taskKind) &&
                      !selectedAssetId)
                  }
                  className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
                >
                  {createTask.isPending ? "Submitting…" : "Queue task"}
                </button>
                <ErrorMessage message={createTask.error?.message} />
              </form>

              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  createAgentTask.mutate();
                }}
              >
                <h4 className="text-sm font-medium">Run a specialist task</h4>
                <label className="block text-xs text-muted-foreground">
                  Agent
                  <select
                    className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                    value={agentId}
                    onChange={(event) => setAgentId(event.target.value)}
                  >
                    {ADAPTIVE_AGENTS.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                </label>
                {tasks.data?.length ? (
                  <label className="block text-xs text-muted-foreground">
                    Depends on (optional)
                    <select
                      multiple
                      className="mt-1 block min-h-20 w-full rounded-md border bg-background p-2 text-sm text-foreground"
                      value={agentDependsOn}
                      onChange={(event) =>
                        setAgentDependsOn(
                          Array.from(event.target.selectedOptions, (option) => option.value),
                        )
                      }
                    >
                      {tasks.data
                        .filter((task) => task.status !== "failed" && task.status !== "cancelled")
                        .map((task) => (
                          <option key={task.id} value={task.id}>
                            {task.name} · {task.status}
                          </option>
                        ))}
                    </select>
                  </label>
                ) : null}
                {agentId === "audio-ai" ? (
                  <label className="block text-xs text-muted-foreground">
                    Audio output
                    <select
                      className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                      value={audioAgentOutput}
                      onChange={(event) =>
                        setAudioAgentOutput(event.target.value === "module" ? "module" : "tone")
                      }
                    >
                      <option value="tone">Procedural WAV tone</option>
                      <option value="module">Roblox Sound service module</option>
                    </select>
                  </label>
                ) : null}
                <label className="block text-xs text-muted-foreground">
                  Task name
                  <input
                    className="mt-1 block w-full rounded-md border bg-background p-2 text-sm text-foreground"
                    value={agentTaskName}
                    maxLength={64}
                    onChange={(event) => setAgentTaskName(event.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  disabled={createAgentTask.isPending || !agentTaskName.trim()}
                  className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
                >
                  {createAgentTask.isPending ? "Submitting…" : "Queue agent task"}
                </button>
                <ErrorMessage message={createAgentTask.error?.message} />
              </form>
            </div>

            <div className="mt-4 border-t pt-4">
              <h4 className="text-sm font-medium">Task queue and history</h4>
              {tasks.isLoading ? (
                <p className="mt-2 text-sm text-muted-foreground">Loading task history…</p>
              ) : tasks.data?.length ? (
                <ul className="mt-2 space-y-2">
                  {tasks.data.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      onCancel={(id) => cancelTask.mutate(id)}
                      cancelling={cancelTask.isPending}
                    />
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">No tasks yet.</p>
              )}
              <ErrorMessage message={tasks.error?.message} />
              <ErrorMessage message={cancelTask.error?.message} />
            </div>

            <div className="mt-4 border-t pt-4">
              <h4 className="text-sm font-medium">Persistent world area registry</h4>
              <p className="mt-1 text-xs text-muted-foreground">
                Registry status reflects saved planning records, not production Roblox geometry or
                runtime verification.
              </p>
              {worldAreas.data?.length ? (
                <ul className="mt-2 space-y-2">
                  {worldAreas.data.map((area) => (
                    <WorldAreaRow key={area.area_key} area={area} />
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  No world areas are registered yet. Queue a World blueprint task to add one.
                </p>
              )}
              <ErrorMessage message={worldAreas.error?.message} />
            </div>

            <div className="mt-4 border-t pt-4">
              <div className="flex items-center justify-between gap-3">
                <h4 className="text-sm font-medium">Managed assets</h4>
                <button
                  type="button"
                  onClick={() => importAsset.mutate()}
                  disabled={importAsset.isPending}
                  className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
                >
                  {importAsset.isPending ? "Importing…" : "Import asset"}
                </button>
              </div>
              {assets.data?.length ? (
                <ul className="mt-2 space-y-2">
                  {assets.data.map((asset) => (
                    <li key={asset.id} className="rounded-md bg-muted/40 p-3 text-sm">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-medium">
                            {asset.name} · v{asset.version}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {asset.kind} · {asset.file_name} · {formatBytes(asset.size_bytes)} ·{" "}
                            {asset.sha256.slice(0, 12)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => exportAsset.mutate(asset.id)}
                          disabled={exportAsset.isPending}
                          className="shrink-0 rounded border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"
                        >
                          Export
                        </button>
                      </div>
                      <AssetHistory asset={asset} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  Generated asset metadata will appear here.
                </p>
              )}
              {importAsset.data ? (
                <div className="mt-2 text-xs text-muted-foreground">
                  <p>
                    Imported {importAsset.data.name} ·{" "}
                    {importAsset.data.duplicate ? "duplicate detected" : "new asset"} ·{" "}
                    {importAsset.data.validation.valid ? "valid format" : "validation issues"}
                  </p>
                  {importAsset.data.validation.issues.map((issue) => (
                    <p key={issue} className="text-destructive">
                      {issue}
                    </p>
                  ))}
                </div>
              ) : null}
              {exportAsset.data ? (
                <p className="mt-2 text-xs text-muted-foreground">Asset exported successfully.</p>
              ) : null}
              <ErrorMessage message={importAsset.error?.message} />
              <ErrorMessage message={exportAsset.error?.message} />
              <ErrorMessage message={assets.error?.message} />
            </div>
          </>
        ) : null}
      </section>

      <p className="text-xs text-muted-foreground">
        The Python service uses procedural fallbacks when Blender or ComfyUI is unavailable.
        Blender, ComfyUI, Audacity, Ollama models, and Roblox runtime testing are not assumed or
        bundled. Existing chat provider settings are separate and are not restricted by this
        local-service free-only policy.
      </p>
      {report?.warnings.map((warning) => (
        <p key={warning} className="text-xs text-amber-700 dark:text-amber-400">
          {warning}
        </p>
      ))}
    </div>
  );
}

export default AdaptiveSystemTab;
