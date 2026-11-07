import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, Play, X } from "lucide-react";
import { useState } from "react";

import { desktop } from "@/lib/desktop";
import type { AssetTask } from "@/types/desktop";

function RecoveryTask({
  task,
  tasks,
  onDismiss,
}: {
  task: AssetTask;
  tasks: readonly AssetTask[];
  onDismiss: () => void;
}) {
  const queryClient = useQueryClient();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const resume = useMutation({
    mutationFn: () => desktop.resumeAssetTask(task.id),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["generation-recovery"] }),
        queryClient.invalidateQueries({ queryKey: ["asset-manager-tasks"] }),
      ]);
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ["generation-recovery"] });
    },
  });
  const completedDependencies = task.depends_on.filter(
    (id) => tasks.find((candidate) => candidate.id === id)?.status === "completed",
  ).length;
  const pendingDependencies = task.depends_on.length - completedDependencies;

  return (
    <article className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 shadow-lg sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold tracking-[0.16em] text-amber-700 dark:text-amber-300">
            GENERATION INTERRUPTED
          </p>
          <h2 className="mt-1 text-lg font-semibold">{task.name}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Your saved task request and progress are ready to inspect. BloxBot will not resume work
            until you choose to continue.
          </p>
        </div>
        <button
          type="button"
          className="rounded-md p-2 text-muted-foreground hover:bg-accent"
          onClick={onDismiss}
          aria-label="Dismiss recovery notice without deleting saved progress"
          title="Dismiss; saved progress is kept"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Project task</dt>
          <dd className="font-medium">{task.kind}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Last saved operation</dt>
          <dd>{task.checkpoint?.message ?? task.message}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Task dependencies</dt>
          <dd>
            {completedDependencies} complete · {pendingDependencies} remaining
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Last checkpoint</dt>
          <dd>
            {task.checkpoint
              ? new Date(task.checkpoint.created_at).toLocaleString()
              : "No valid checkpoint"}
          </dd>
        </div>
      </dl>

      <details className="mt-4 rounded-md border bg-background/70 p-3" open={detailsOpen}>
        <summary
          className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium"
          onClick={(event) => {
            event.preventDefault();
            setDetailsOpen((open) => !open);
          }}
        >
          <Eye size={15} aria-hidden="true" />
          {detailsOpen ? "Hide saved progress" : "View saved progress"}
        </summary>
        {detailsOpen ? (
          <div className="mt-3 space-y-3">
            <p className="text-sm text-muted-foreground">
              {task.resumable
                ? "Task parameters and dependency links passed integrity checks. Already committed outputs are revalidated and reused where available. If an external tool was interrupted before committing output, that incomplete stage may need to run again."
                : "This record is missing an intact saved request or checkpoint and cannot be resumed safely."}
            </p>
            <pre className="max-h-48 overflow-auto rounded bg-muted p-2 text-xs">
              {JSON.stringify(
                {
                  request: task.request,
                  agent: task.agent_id,
                  depends_on: task.depends_on,
                  checkpoints: task.checkpoints,
                },
                null,
                2,
              )}
            </pre>
          </div>
        ) : null}
      </details>

      {resume.error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          Could not resume this task: {resume.error.message}
        </p>
      ) : null}

      <button
        type="button"
        className="mt-4 flex min-h-14 w-full items-center justify-center gap-3 rounded-lg bg-primary px-5 py-4 text-base font-bold text-primary-foreground shadow-md transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-16 sm:text-lg"
        onClick={() => resume.mutate()}
        disabled={!task.resumable || resume.isPending || task.status !== "interrupted"}
      >
        <Play size={20} fill="currentColor" aria-hidden="true" />
        {resume.isPending ? "RESTORING SAVED TASK…" : "CONTINUE GENERATION"}
      </button>
    </article>
  );
}

export default function GenerationRecoveryBanner() {
  const [dismissed, setDismissed] = useState(false);
  const recovery = useQuery({
    queryKey: ["generation-recovery"],
    queryFn: async () => {
      if (!window.bloxbot) return [];
      const current = await desktop.getAssetManagerStatus();
      if (current.state === "running") return desktop.listRecoverableAssetTasks();
      if (!current.pythonAvailable) return [];
      const started = await desktop.startAssetManager();
      if (started.state !== "running") {
        throw new Error(started.message);
      }
      return desktop.listRecoverableAssetTasks();
    },
    refetchInterval: 5_000,
    retry: 1,
  });
  const tasksQuery = useQuery({
    queryKey: ["asset-manager-tasks"],
    queryFn: () => desktop.listAssetTasks(),
    enabled: Boolean(recovery.data?.length),
    refetchInterval: recovery.data?.length ? 5_000 : false,
  });

  if (dismissed) return null;
  if (recovery.error) {
    return (
      <p
        role="alert"
        className="shrink-0 border-b border-destructive/40 p-3 text-sm text-destructive"
      >
        BloxBot could not scan saved generation progress: {recovery.error.message}
      </p>
    );
  }
  if (!recovery.data?.length) return null;

  return (
    <section
      aria-label="Interrupted generation recovery"
      className="max-h-[55vh] shrink-0 space-y-3 overflow-y-auto border-b bg-background p-3 sm:p-5"
    >
      {recovery.data.map((task) => (
        <RecoveryTask
          key={task.id}
          task={task}
          tasks={tasksQuery.data ?? []}
          onDismiss={() => setDismissed(true)}
        />
      ))}
    </section>
  );
}
