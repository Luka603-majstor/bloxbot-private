import { AlertTriangle, Check, Circle, LoaderCircle, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useSendMessage } from "@/hooks/mutations/useSendMessage";
import { useSessionStatus } from "@/hooks/useSessionStatuses";
import {
  type PipelineAssetVerification,
  type PipelineSafety,
  type PipelineTask,
  useTaskPipeline,
} from "@/hooks/useTaskPipeline";
import { desktop } from "@/lib/desktop";
import { retryStatusPresentation } from "@/lib/opencode/retryStatus";
import { type ProjectWorkflowRun, projectWorkflowResumePrompt } from "@/lib/projectWorkflowLedger";
import { useActiveSession } from "@/providers/ActiveSessionProvider";
import { useStudioTargetOptional } from "@/providers/StudioTargetProvider";
import type { StudioBuildPlan, StudioScriptChangeReview } from "@/types/desktop";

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

function BuildCheckList({ plan }: { plan: StudioBuildPlan }) {
  if (plan.requiredChecks.length === 0) {
    return (
      <p className="mt-2 text-[10px] text-amber-700 dark:text-amber-300">
        No required checks were recorded.
      </p>
    );
  }
  return (
    <ul className="mt-2 space-y-1" aria-label="Required check results">
      {plan.requiredChecks.map((checkId) => {
        const result = plan.checkResults.find((item) => item.checkId === checkId);
        const label =
          result?.status === "pass"
            ? "Pass"
            : result?.status === "fail"
              ? "Fail"
              : result?.status === "not_testable"
                ? "Not testable"
                : "Not run";
        const color =
          result?.status === "pass"
            ? "text-emerald-700 dark:text-emerald-300"
            : result?.status === "fail"
              ? "text-destructive"
              : "text-amber-700 dark:text-amber-300";
        return (
          <li key={checkId} className="rounded border px-2 py-1">
            <p className="text-[10px]">
              <span className={color}>{label}</span>
              <span className="ml-1 font-medium">{checkId}</span>
              {result ? (
                <span className="ml-1 text-muted-foreground">via {result.toolName}</span>
              ) : null}
            </p>
            {result?.evidence ? (
              <p className="mt-0.5 break-words text-[10px] text-muted-foreground">
                {result.evidence}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export default function TaskPipeline() {
  const { activeSessionId } = useActiveSession();
  const selectedStudioId = useStudioTargetOptional()?.selected?.key ?? null;
  const sessionStatus = useSessionStatus(activeSessionId);
  const isBusy = sessionStatus !== undefined && sessionStatus.type !== "idle";
  const pipeline = useTaskPipeline();
  const [resumeError, setResumeError] = useState<string | null>(null);
  const resumeWorkflow = useSendMessage({ onError: (error) => setResumeError(error.message) });
  const [assetDecisionPending, setAssetDecisionPending] = useState<string | null>(null);
  const [assetDecisionError, setAssetDecisionError] = useState<string | null>(null);
  const [scriptReviews, setScriptReviews] = useState<readonly StudioScriptChangeReview[]>([]);
  const [scriptDecisionPending, setScriptDecisionPending] = useState<string | null>(null);
  const [scriptReviewError, setScriptReviewError] = useState<string | null>(null);
  const [studioBuildPlan, setStudioBuildPlan] = useState<StudioBuildPlan | null>(null);
  const [buildPlanError, setBuildPlanError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedStudioId) {
      setScriptReviews([]);
      setScriptReviewError(null);
      setStudioBuildPlan(null);
      setBuildPlanError(null);
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const reviews = await desktop.listPendingStudioScriptReviews(selectedStudioId);
        const plan = await desktop.getStudioBuildPlan(selectedStudioId);
        if (active) {
          setScriptReviews(reviews);
          setScriptReviewError(null);
          setStudioBuildPlan(plan);
          setBuildPlanError(null);
        }
      } catch (cause) {
        if (active) {
          setScriptReviewError(
            cause instanceof Error ? cause.message : "Couldn't load pending script reviews.",
          );
          setBuildPlanError(
            cause instanceof Error ? cause.message : "Couldn't load the saved Studio build plan.",
          );
        }
      }
    };
    void refresh();
    const intervalId = window.setInterval(() => void refresh(), 1_000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [selectedStudioId]);

  async function decideScriptReview(review: StudioScriptChangeReview, approved: boolean) {
    if (review.studioId !== selectedStudioId) return;
    setScriptDecisionPending(review.id);
    setScriptReviewError(null);
    try {
      const submitted = await desktop.decideStudioScriptReview(
        review.studioId,
        review.id,
        approved,
      );
      if (!submitted) throw new Error("This script review is no longer waiting for a decision.");
      setScriptReviews((current) => current.filter((entry) => entry.id !== review.id));
    } catch (cause) {
      setScriptReviewError(
        cause instanceof Error ? cause.message : "The script review decision failed.",
      );
    } finally {
      setScriptDecisionPending(null);
    }
  }

  async function decideAssetInsertion(
    request: { id: string; assetId: string | null; studioId: string | null },
    approved: boolean,
  ) {
    if (!request.assetId || !request.studioId || request.studioId !== selectedStudioId) return;
    setAssetDecisionPending(request.id);
    setAssetDecisionError(null);
    try {
      const submitted = await desktop.decideStudioAssetInsertion(
        request.studioId,
        request.assetId,
        approved,
      );
      if (!submitted) throw new Error("This asset review is no longer waiting for a decision.");
    } catch (cause) {
      setAssetDecisionError(
        cause instanceof Error ? cause.message : "The asset insertion decision failed.",
      );
    } finally {
      setAssetDecisionPending(null);
    }
  }

  function resumeSavedWorkflow(run: ProjectWorkflowRun) {
    setResumeError(null);
    resumeWorkflow.mutate({ text: projectWorkflowResumePrompt(run) });
  }

  if (!pipeline) {
    if (!isBusy && scriptReviews.length === 0 && !studioBuildPlan && !buildPlanError) return null;
    return (
      <details className="group shrink-0 border-b bg-background px-3 py-2">
        <summary className="flex cursor-pointer list-none items-center gap-2 text-xs marker:hidden [&::-webkit-details-marker]:hidden">
          <span className="font-medium">Task pipeline</span>
          <span className="text-amber-700 dark:text-amber-300">Checklist not created yet</span>
        </summary>
        <output className="px-2 pt-2 text-xs leading-5 text-muted-foreground">
          Multi-step work should have an ordered checklist before project changes, with progress
          updated as each step and verification completes.
        </output>
        {studioBuildPlan ? (
          <section
            className="mt-2 rounded-md border px-2 py-2"
            aria-label="Recorded Studio build plan"
          >
            <h3 className="text-[10px] font-semibold uppercase tracking-wide">
              Recorded build plan
            </h3>
            <ol className="mt-1 list-decimal space-y-1 pl-4 text-[10px]">
              {studioBuildPlan.tasks.map((task) => (
                <li key={task.id}>
                  <span className="text-muted-foreground">{task.status.replace("_", " ")} · </span>
                  {task.title}
                </li>
              ))}
            </ol>
            <BuildCheckList plan={studioBuildPlan} />
          </section>
        ) : null}
        {buildPlanError ? (
          <p role="alert" className="mt-2 text-[10px] text-destructive">
            {buildPlanError}
          </p>
        ) : null}
        {scriptReviews.map((review) => (
          <article key={review.id} className="mt-2 rounded-md border border-amber-500/40 p-2">
            <h3 className="text-[11px] font-semibold">
              {review.action === "created"
                ? "New script needs approval"
                : "Script change needs approval"}
            </h3>
            <p className="mt-1 break-all font-mono text-[10px]">{review.path}</p>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-[10px] leading-4">
              {review.diff}
            </pre>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => void decideScriptReview(review, true)}
                disabled={review.studioId !== selectedStudioId || scriptDecisionPending !== null}
                className="rounded bg-foreground px-2 py-1 text-[10px] font-medium text-background disabled:opacity-50"
              >
                {scriptDecisionPending === review.id ? "Submitting…" : "Approve this change"}
              </button>
              <button
                type="button"
                onClick={() => void decideScriptReview(review, false)}
                disabled={review.studioId !== selectedStudioId || scriptDecisionPending !== null}
                className="rounded border px-2 py-1 text-[10px] font-medium disabled:opacity-50"
              >
                Decline
              </button>
            </div>
          </article>
        ))}
        {scriptReviewError ? (
          <p role="alert" className="mt-2 text-[10px] text-destructive">
            {scriptReviewError}
          </p>
        ) : null}
      </details>
    );
  }
  if (
    pipeline.tasks.length === 0 &&
    !pipeline.blueprint &&
    pipeline.testEvidence.length === 0 &&
    pipeline.documentationReceipts.length === 0 &&
    pipeline.assetProvenance.length === 0 &&
    scriptReviews.length === 0 &&
    !scriptReviewError &&
    !studioBuildPlan &&
    !buildPlanError &&
    (pipeline.workflowRuns?.length ?? 0) === 0
  ) {
    return null;
  }

  const { completedChecks, totalChecks, tasks, activeTool } = pipeline;
  const visibleTasks: PipelineTask[] = studioBuildPlan
    ? studioBuildPlan.tasks.map((task) => {
        const status =
          task.status === "completed"
            ? "completed"
            : task.status === "in_progress"
              ? "in-progress"
              : "pending";
        return {
          id: task.id,
          title: task.title,
          status,
          reportedStatus: status,
          priority: "medium",
          touchedAssets: [],
          safety: "verification",
          assetVerifications: [],
        };
      })
    : tasks;
  const visibleActiveTaskIndex = visibleTasks.findIndex((task) => task.status === "in-progress");
  const visiblePendingTaskIndex = visibleTasks.findIndex((task) => task.status === "pending");
  const visibleTaskIndex =
    visibleActiveTaskIndex >= 0 ? visibleActiveTaskIndex : visiblePendingTaskIndex;
  const visibleActiveTask = visibleTasks[visibleTaskIndex] ?? null;
  const visibleCompletedChecks = studioBuildPlan
    ? visibleTasks.filter((task) => task.status === "completed").length +
      studioBuildPlan.checkResults.filter((result) => result.status === "pass").length
    : completedChecks;
  const visibleTotalChecks = studioBuildPlan
    ? visibleTasks.length + studioBuildPlan.requiredChecks.length
    : totalChecks;
  const visibleProgress =
    visibleTotalChecks === 0 ? 0 : Math.round((visibleCompletedChecks / visibleTotalChecks) * 100);
  const blueprint = pipeline.blueprint;
  const assetVerification = new Map<string, PipelineAssetVerification>(
    tasks.flatMap((task) => task.assetVerifications.map((asset) => [asset.id, asset] as const)),
  );
  const currentLabel =
    sessionStatus?.type === "retry"
      ? `${retryStatusPresentation(sessionStatus.message).label} · attempt ${sessionStatus.attempt}`
      : activeTool
        ? `${activeTool.status === "running" ? "Running" : "Starting"} ${activeTool.name}`
        : visibleActiveTask?.status === "in-progress"
          ? visibleActiveTask.title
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
          {visibleCompletedChecks}/{visibleTotalChecks}
        </span>
        <div
          role="progressbar"
          aria-label="Build and acceptance progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={visibleProgress}
          className="col-span-3 h-1 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-emerald-500 transition-[width] duration-500 ease-out"
            style={{ width: `${visibleProgress}%` }}
          />
        </div>
        <span className="sr-only">
          {visibleProgress}% resolved. {visibleCompletedChecks} of {visibleTotalChecks} checks.
          Expand to view build details.
        </span>
      </summary>
      {sessionStatus?.type === "retry" ? (
        <output className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-4 text-amber-800 dark:text-amber-200">
          {retryStatusPresentation(sessionStatus.message).detail}
        </output>
      ) : null}
      {pipeline.workflowError ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {pipeline.workflowError}
        </p>
      ) : null}
      {resumeError ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {resumeError}
        </p>
      ) : null}
      {studioBuildPlan ? (
        <section
          className="mt-2 rounded-md border px-2 py-2"
          aria-label="Recorded Studio build plan"
        >
          <h3 className="text-[10px] font-semibold uppercase tracking-wide">
            Build gate · {studioBuildPlan.projectKey}
          </h3>
          <p className="mt-1 text-[10px] text-muted-foreground">
            The saved Studio plan below is the authoritative task list for this target.
          </p>
          <BuildCheckList plan={studioBuildPlan} />
        </section>
      ) : null}
      {buildPlanError ? (
        <p role="alert" className="mt-2 text-[10px] text-destructive">
          {buildPlanError}
        </p>
      ) : null}
      {scriptReviews.length > 0 || scriptReviewError ? (
        <section className="mt-2 space-y-2" aria-label="Pending script change reviews">
          {scriptReviews.map((review) => {
            const selected = review.studioId === selectedStudioId;
            return (
              <article key={review.id} className="rounded-md border border-amber-500/40 p-2">
                <h3 className="text-[11px] font-semibold">
                  {review.action === "created"
                    ? "New script needs approval"
                    : "Script change needs approval"}
                </h3>
                <p className="mt-1 break-all font-mono text-[10px]">{review.path}</p>
                {review.summary ? (
                  <p className="mt-1 text-[10px] text-muted-foreground">{review.summary}</p>
                ) : null}
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-[10px] leading-4">
                  {review.diff}
                </pre>
                {!selected ? (
                  <p className="mt-1 text-[10px] text-destructive">
                    Select the exact Studio target before deciding.
                  </p>
                ) : null}
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void decideScriptReview(review, true)}
                    disabled={!selected || scriptDecisionPending !== null}
                    className="rounded bg-foreground px-2 py-1 text-[10px] font-medium text-background disabled:opacity-50"
                  >
                    {scriptDecisionPending === review.id ? "Submitting…" : "Approve this change"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void decideScriptReview(review, false)}
                    disabled={!selected || scriptDecisionPending !== null}
                    className="rounded border px-2 py-1 text-[10px] font-medium disabled:opacity-50"
                  >
                    Decline
                  </button>
                </div>
              </article>
            );
          })}
          {scriptReviewError ? (
            <p role="alert" className="text-[10px] text-destructive">
              {scriptReviewError}
            </p>
          ) : null}
        </section>
      ) : null}
      {(() => {
        const savedRun = pipeline.workflowRuns?.[0];
        if (!savedRun || savedRun.turnKey === pipeline.turnKey) return null;
        return (
          <section className="mt-2 rounded-md border bg-muted/30 px-2 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[10px] text-muted-foreground">
                Saved run · {new Date(savedRun.updatedAt).toLocaleString()} ·{" "}
                {savedRun.tasks.filter((task) => task.status === "completed").length}/
                {savedRun.tasks.length} checklist steps marked complete
              </div>
              <button
                type="button"
                disabled={isBusy || resumeWorkflow.isPending}
                onClick={() => resumeSavedWorkflow(savedRun)}
                className="rounded border px-2 py-1 text-[10px] font-medium hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
              >
                {resumeWorkflow.isPending ? "Resuming…" : "Resume saved workflow"}
              </button>
            </div>
            <ul className="mt-2 space-y-1">
              {savedRun.tasks.slice(0, 8).map((task) => (
                <li key={task.id} className="break-words text-[10px] text-muted-foreground">
                  {task.status === "completed"
                    ? "Done"
                    : task.status === "in-progress"
                      ? "In progress"
                      : "Pending"}
                  : {task.title}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
              Saved status is historical; resume re-inspects Studio and re-runs checks rather than
              treating old evidence as current.
            </p>
          </section>
        );
      })()}
      <div className="max-h-64 overflow-y-auto pt-2">
        {visibleTasks.length > 0 ? (
          <>
            <ol className="space-y-2">
              {visibleTasks.map((task, index) => (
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
              {visibleActiveTask
                ? `Current step ${visibleTaskIndex + 1} of ${visibleTasks.length}. Safety labels are advisory.`
                : visibleTotalChecks > 0 && visibleCompletedChecks === visibleTotalChecks
                  ? "All build steps and acceptance checks are verified."
                  : "Build steps are complete; acceptance checks remain open."}
            </p>
          </>
        ) : (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            {blueprint
              ? "Blueprint is ready; task steps will appear when the assistant creates the checklist."
              : "No checklist steps were recorded for this turn."}
          </p>
        )}
        {pipeline.testEvidence.length > 0 ? (
          <section className="mt-2 border-t px-2 pt-2" aria-label="Observed Studio test activity">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Observed Studio test activity
            </h4>
            <ul className="mt-1 space-y-1">
              {pipeline.testEvidence.map((evidence) => (
                <li
                  key={evidence.id}
                  className="flex items-center justify-between gap-2 text-[10px]"
                >
                  <span className="min-w-0 truncate font-mono">{evidence.toolName}</span>
                  <span
                    className={
                      evidence.status === "failed"
                        ? "shrink-0 text-destructive"
                        : "shrink-0 text-muted-foreground"
                    }
                  >
                    {evidence.status === "completed"
                      ? "Call completed"
                      : evidence.status === "failed"
                        ? "Call failed"
                        : evidence.status === "running"
                          ? "Running"
                          : "Queued"}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-1 text-[10px] text-muted-foreground">
              Tool calls show what was observed, not an automatic test pass/fail verdict.
            </p>
          </section>
        ) : null}
        {pipeline.documentationReceipts.length > 0 ? (
          <section className="mt-2 border-t px-2 pt-2" aria-label="Official documentation receipts">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Documentation research receipts
            </h4>
            <ul className="mt-1 space-y-2">
              {pipeline.documentationReceipts.map((receipt) => (
                <li key={receipt.id} className="rounded border px-2 py-1.5">
                  <p className="text-[10px] font-medium">
                    {receipt.status === "completed"
                      ? receipt.officialRobloxDocs
                        ? "Fetched from official Roblox docs"
                        : "Fetched from a non-verified source"
                      : receipt.status === "failed"
                        ? "Documentation fetch failed"
                        : receipt.status === "running"
                          ? "Fetching documentation"
                          : "Documentation fetch queued"}
                  </p>
                  {receipt.url ? (
                    <a
                      className="mt-0.5 block break-all text-[10px] text-sky-700 underline dark:text-sky-300"
                      href={receipt.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {receipt.url}
                    </a>
                  ) : (
                    <p className="mt-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                      No source URL was recorded.
                    </p>
                  )}
                  {receipt.excerpt ? (
                    <p className="mt-1 break-words text-[10px] text-muted-foreground">
                      {receipt.excerpt}
                    </p>
                  ) : receipt.status === "completed" ? (
                    <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-300">
                      No documentation excerpt was returned.
                    </p>
                  ) : null}
                  {receipt.officialRobloxDocs ? (
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      Official domain match only; content and API applicability still need review.
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {pipeline.assetProvenance.length > 0 ? (
          <section className="mt-2 border-t px-2 pt-2" aria-label="Asset provenance review">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Asset provenance and review
            </h4>
            <ul className="mt-1 space-y-2">
              {pipeline.assetProvenance.map((receipt) => (
                <li key={receipt.id} className="rounded border px-2 py-1.5">
                  <p className="text-[10px] font-medium">
                    {receipt.action === "search" ? "Studio asset search" : "Studio asset insertion"}{" "}
                    · {receipt.status}
                    {receipt.assetId ? ` · ID ${receipt.assetId}` : ""}
                  </p>
                  {receipt.licensingEvidenceReturned ? (
                    <p className="mt-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                      The returned text mentions licensing; this is not independent verification.
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                      No licensing evidence was present in the captured tool output.
                    </p>
                  )}
                  {receipt.excerpt ? (
                    <p className="mt-1 break-words text-[10px] text-muted-foreground">
                      {receipt.excerpt}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            {pipeline.assetInsertionApprovals.map((request) => {
              const isSelectedStudio =
                request.studioId !== null && request.studioId === selectedStudioId;
              const canDecide =
                request.status === "running" &&
                request.assetId !== null &&
                request.studioId !== null &&
                isSelectedStudio;
              return (
                <div key={request.id} className="mt-2 rounded-md border border-amber-500/30 p-2">
                  <p className="text-[10px] font-medium">Insertion paused for your decision</p>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                    Asset ID {request.assetId ?? "unreadable"} for Studio{" "}
                    {request.studioId ?? "not specified"}. Review the metadata above. BloxBot has
                    not verified license rights or asset safety.
                  </p>
                  {!isSelectedStudio ? (
                    <p className="mt-1 text-[10px] text-destructive">
                      Select the exact target Studio to review this insertion.
                    </p>
                  ) : null}
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => void decideAssetInsertion(request, true)}
                      disabled={!canDecide || assetDecisionPending !== null}
                      className="rounded bg-foreground px-2 py-1 text-[10px] font-medium text-background disabled:opacity-50"
                    >
                      {assetDecisionPending === request.id
                        ? "Submitting…"
                        : "Approve one insertion"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void decideAssetInsertion(request, false)}
                      disabled={!canDecide || assetDecisionPending !== null}
                      className="rounded border px-2 py-1 text-[10px] font-medium disabled:opacity-50"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              );
            })}
            {assetDecisionError ? (
              <p role="alert" className="mt-2 text-[10px] text-destructive">
                {assetDecisionError}
              </p>
            ) : null}
            <p className="mt-1 text-[10px] text-muted-foreground">
              Asset search metadata and BloxBot ranking do not establish licensing or safety.
            </p>
          </section>
        ) : null}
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
