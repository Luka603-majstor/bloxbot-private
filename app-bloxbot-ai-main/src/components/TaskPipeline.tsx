import { AlertTriangle, Check, Circle, LoaderCircle, ShieldAlert, ShieldCheck } from "lucide-react";
import { useSessionStatus } from "@/hooks/useSessionStatuses";
import {
  type PipelineAssetVerification,
  type PipelineSafety,
  type PipelineTask,
  useTaskPipeline,
} from "@/hooks/useTaskPipeline";
import { retryStatusPresentation } from "@/lib/opencode/retryStatus";
import { useActiveSession } from "@/providers/ActiveSessionProvider";

const safetyPresentation: Record<
  PipelineSafety,
  { label: string; className: string; Icon: typeof ShieldCheck }
> = {
  safe: {
    label: "Safe change",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    Icon: ShieldCheck,
  },
  verification: {
    label: "Needs verification",
    className: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    Icon: AlertTriangle,
  },
  risky: {
    label: "Risky / experimental",
    className: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
    Icon: ShieldAlert,
  },
};

function SafetyBadge({ safety }: { safety: PipelineSafety }) {
  const { label, className, Icon } = safetyPresentation[safety];
  return (
    <span
      title={`${label}. Classification is based on task and tool wording; verify before applying changes.`}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] ${className}`}
    >
      <Icon aria-hidden="true" size={11} />
      {label}
    </span>
  );
}

function TaskStatusIcon({ task }: { task: PipelineTask }) {
  if (task.status === "completed") {
    return (
      <Check
        aria-label="Completed"
        size={13}
        className="shrink-0 text-emerald-600 dark:text-emerald-400"
      />
    );
  }
  if (task.status === "in-progress") {
    return (
      <LoaderCircle
        aria-label="In progress"
        size={13}
        className="shrink-0 animate-spin text-blue-600 dark:text-blue-400"
      />
    );
  }
  return <Circle aria-label="Pending" size={13} className="shrink-0 text-muted-foreground/60" />;
}

function VerificationStatus({
  status,
  reason,
}: {
  status: "verified" | "unresolved" | "needs_user_playtest";
  reason?: string;
}) {
  const label =
    status === "verified"
      ? "Paths verified"
      : status === "needs_user_playtest"
        ? "Needs user playtest"
        : "Unresolved";
  const color =
    status === "verified"
      ? "text-emerald-700 dark:text-emerald-300"
      : status === "needs_user_playtest"
        ? "text-amber-700 dark:text-amber-300"
        : "text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] ${color}`} title={reason ?? label}>
      {status === "verified" ? (
        <Check aria-hidden="true" size={11} />
      ) : status === "needs_user_playtest" ? (
        <AlertTriangle aria-hidden="true" size={11} />
      ) : (
        <Circle aria-hidden="true" size={11} />
      )}
      {label}
    </span>
  );
}

function boundsText(bounds: {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}) {
  const point = ({ x, y, z }: { x: number; y: number; z: number }) => `(${x}, ${y}, ${z})`;
  return `${point(bounds.min)} – ${point(bounds.max)}`;
}

export default function TaskPipeline() {
  const { activeSessionId } = useActiveSession();
  const sessionStatus = useSessionStatus(activeSessionId);
  const isBusy = sessionStatus !== undefined && sessionStatus.type !== "idle";
  const pipeline = useTaskPipeline();
  if (!pipeline || (pipeline.tasks.length === 0 && !pipeline.blueprint)) return null;

  const { activeTask, activeTaskIndex, completedChecks, totalChecks, progress, tasks, activeTool } =
    pipeline;
  const blueprint = pipeline.blueprint;
  const assetVerification = new Map<string, PipelineAssetVerification>(
    tasks.flatMap((task) => task.assetVerifications.map((asset) => [asset.id, asset] as const)),
  );
  const currentLabel =
    sessionStatus?.type === "retry"
      ? `${retryStatusPresentation(sessionStatus.message).label} · attempt ${sessionStatus.attempt}`
      : activeTool
        ? `${activeTool.status === "running" ? "Running" : "Starting"} ${activeTool.name}`
        : activeTask?.status === "in-progress"
          ? activeTask.reportedStatus === "completed"
            ? `Verifying ${activeTask.title}`
            : activeTask.title
          : isBusy
            ? "Preparing next step"
            : "Pipeline ready";

  return (
    <details className="group shrink-0 border-b bg-background px-3 py-2">
      <summary className="grid cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 text-xs marker:hidden [&::-webkit-details-marker]:hidden">
        <span className="font-medium">Task pipeline</span>
        <span className="min-w-0 truncate text-muted-foreground" title={currentLabel}>
          {currentLabel}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {completedChecks}/{totalChecks}
        </span>
        <div
          role="progressbar"
          aria-label="Build and acceptance progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          className="col-span-3 h-1 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-emerald-500 transition-[width] duration-500 ease-out"
            style={{ width: `${progress}%` }}
          />
        </div>
        <span className="sr-only">
          {progress}% resolved. {completedChecks} of {totalChecks} checks. Expand to view build
          details.
        </span>
      </summary>
      {sessionStatus?.type === "retry" ? (
        <output className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-4 text-amber-800 dark:text-amber-200">
          {retryStatusPresentation(sessionStatus.message).detail}
        </output>
      ) : null}
      <div className="max-h-64 overflow-y-auto pt-2">
        {tasks.length > 0 ? (
          <>
            <ol className="space-y-2">
              {tasks.map((task, index) => (
                <li
                  key={task.id}
                  className={`rounded-md px-2 py-1.5 ${
                    task.status === "in-progress" ? "bg-muted/70" : ""
                  }`}
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <TaskStatusIcon task={task} />
                    <div className="min-w-0 flex-1">
                      <p
                        className={`break-words text-xs ${
                          task.status === "completed"
                            ? "text-muted-foreground line-through"
                            : "text-foreground"
                        }`}
                      >
                        <span className="mr-1 text-muted-foreground">Step {index + 1}:</span>
                        {task.title}
                      </p>
                      {task.reportedStatus === "completed" && task.status !== "completed" ? (
                        <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-300">
                          Waiting for Studio path verification
                        </p>
                      ) : null}
                      {task.isBlueprintVerification ? (
                        <p className="mt-1 text-[10px] text-muted-foreground">
                          Planned target verification
                        </p>
                      ) : null}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <SafetyBadge safety={task.safety} />
                        {task.priority && task.priority !== "medium" ? (
                          <span className="text-[10px] text-muted-foreground">
                            {task.priority} priority
                          </span>
                        ) : null}
                      </div>
                      {task.touchedAssets.length > 0 ? (
                        <p className="mt-1 break-all text-[10px] leading-4 text-muted-foreground">
                          Assets: {task.touchedAssets.join(", ")}
                        </p>
                      ) : null}
                      {task.assetVerifications.length > 0 ? (
                        <ul className="mt-1 space-y-1">
                          {task.assetVerifications.map((asset) => (
                            <li
                              className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5"
                              key={asset.id}
                            >
                              <span className="min-w-0 break-all text-[10px] text-muted-foreground">
                                {asset.path}
                              </span>
                              <VerificationStatus status={asset.status} reason={asset.reason} />
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            <p className="px-2 pt-2 text-[10px] text-muted-foreground">
              {activeTask
                ? `Current step ${activeTaskIndex + 1} of ${tasks.length}. Safety labels are advisory.`
                : totalChecks > 0 && completedChecks === totalChecks
                  ? "All build steps and acceptance checks are verified."
                  : "Build steps are complete; acceptance checks remain open."}
            </p>
          </>
        ) : (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            Blueprint is ready; task steps will appear when the assistant creates the checklist.
          </p>
        )}
        {pipeline.verificationSyncError ? (
          <div
            role="alert"
            className="mt-2 flex items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5"
          >
            <p className="min-w-0 text-[10px] text-amber-800 dark:text-amber-200">
              Studio verification failed: {pipeline.verificationSyncError}
            </p>
            <button
              type="button"
              onClick={pipeline.retryVerification}
              disabled={pipeline.verificationSyncing}
              className="shrink-0 text-[10px] font-medium text-foreground underline-offset-2 hover:underline disabled:opacity-50"
            >
              Retry
            </button>
          </div>
        ) : null}

        {blueprint ? (
          <details className="mt-2 border-t px-2 pt-2">
            <summary className="cursor-pointer text-xs font-medium">
              Game blueprint
              <span className="ml-2 font-normal text-muted-foreground">
                {blueprint.assetList.length} assets · {blueprint.acceptanceCriteria.length} checks
              </span>
            </summary>
            <div className="space-y-3 pb-2 pt-2">
              <section>
                <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Gameplay loop
                </h4>
                <p className="mt-1 whitespace-pre-wrap text-xs leading-5">
                  {blueprint.coreGameplayLoop}
                </p>
              </section>
              {blueprint.zones.length > 0 ? (
                <section>
                  <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Map zones
                  </h4>
                  <ul className="mt-1 space-y-1.5">
                    {blueprint.zones.map((zone) => (
                      <li key={zone.id} className="rounded-md bg-muted/50 px-2 py-1.5 text-xs">
                        <p className="font-medium">{zone.name}</p>
                        <p className="text-[10px] leading-4 text-muted-foreground">
                          {zone.description}
                        </p>
                        <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                          Bounds: {boundsText(zone.bounds)}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {blueprint.playerRoutes.length > 0 ? (
                <section>
                  <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Player routes
                  </h4>
                  <ul className="mt-1 space-y-1 text-xs">
                    {blueprint.playerRoutes.map((route) => (
                      <li key={route.id}>
                        <span className="font-medium">{route.name}:</span> {route.from} → {route.to}
                        {route.waypoints.length > 0 ? (
                          <span className="block break-words font-mono text-[10px] text-muted-foreground">
                            {route.waypoints.map(({ x, y, z }) => `(${x}, ${y}, ${z})`).join(" → ")}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {blueprint.dependencies.length > 0 ? (
                <section>
                  <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Dependencies
                  </h4>
                  <ul className="mt-1 space-y-1 text-xs">
                    {blueprint.dependencies.map((dependency) => (
                      <li key={`${dependency.assetId}:${dependency.dependsOnAssetIds.join(",")}`}>
                        <span className="font-medium">{dependency.assetId}</span>
                        <span className="text-muted-foreground">
                          {" "}
                          depends on {dependency.dependsOnAssetIds.join(", ")} — {dependency.reason}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {blueprint.visualRequirements.length > 0 ? (
                <section>
                  <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Visual direction
                  </h4>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                    {blueprint.visualRequirements.map((requirement) => (
                      <li key={requirement}>{requirement}</li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <section>
                <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Target assets
                </h4>
                <ul className="mt-1 space-y-1">
                  {blueprint.assetList.map((asset) => {
                    const verification = assetVerification.get(asset.id);
                    return (
                      <li className="min-w-0 rounded-md bg-muted/50 px-2 py-1.5" key={asset.id}>
                        <p className="break-all font-mono text-[10px]">{asset.path}</p>
                        <p className="mt-0.5 text-[10px] text-muted-foreground">
                          {asset.name} ({asset.className}) · {asset.task}
                        </p>
                        <VerificationStatus
                          status={verification?.status ?? "unresolved"}
                          reason={verification?.reason ?? "Not mapped to a task in the checklist."}
                        />
                      </li>
                    );
                  })}
                </ul>
              </section>
              <section>
                <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Acceptance checks
                </h4>
                <ul className="mt-1 space-y-1.5">
                  {pipeline.criterionValidations.map(({ criterion, status }) => (
                    <li
                      className="flex items-start justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5"
                      key={criterion.id}
                    >
                      <span className="text-xs">{criterion.description}</span>
                      <VerificationStatus status={status} />
                    </li>
                  ))}
                </ul>
                {pipeline.criterionValidations.length > 0 ? (
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    Behavior checks remain open until playtested; the pipeline never infers a pass
                    from model output.
                  </p>
                ) : null}
              </section>
            </div>
          </details>
        ) : null}
      </div>
    </details>
  );
}
