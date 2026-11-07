import { AlertTriangle, Check, Clock3, RotateCcw, X } from "lucide-react";
import { useState } from "react";

import { type TimelineAction, type TimelineEntry, useTimeline } from "@/hooks/useTimeline";
import { desktop } from "@/lib/desktop";

const actionStyles: Record<TimelineAction, string> = {
  created: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  modified: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  renamed: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  deleted: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
  other: "border-border bg-muted text-muted-foreground",
};

function actionLabel(action: TimelineAction): string {
  return action === "other" ? "Studio call" : action[0].toUpperCase() + action.slice(1);
}

function TimelineCard({
  entry,
  onRollback,
  rollbackPending,
  rollbackDisabled,
  sessionBusy,
}: {
  entry: TimelineEntry;
  onRollback: (entry: TimelineEntry) => void;
  rollbackPending: boolean;
  rollbackDisabled: boolean;
  sessionBusy: boolean;
}) {
  return (
    <li className="relative pb-4 pl-5 last:pb-0">
      <span
        aria-hidden="true"
        className="absolute bottom-0 left-[5px] top-2 border-l border-border last:hidden"
      />
      <span
        aria-hidden="true"
        className="absolute left-0 top-1.5 h-2.5 w-2.5 rounded-full border-2 border-background bg-muted-foreground/50"
      />
      <article className="min-w-0">
        <div className="flex items-start justify-between gap-2">
          <span
            className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${actionStyles[entry.action]}`}
          >
            {actionLabel(entry.action)}
          </span>
          <time
            className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground"
            dateTime={new Date(entry.timestamp).toISOString()}
          >
            <Clock3 aria-hidden="true" size={11} />
            {new Date(entry.timestamp).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        </div>
        <p className="mt-1 break-all text-xs font-medium" title={entry.path}>
          {entry.path}
        </p>
        <p className="mt-0.5 break-words text-[11px] text-muted-foreground">{entry.tool}</p>
        {entry.changed.length > 0 ? (
          <p className="mt-1 break-words text-[10px] leading-4 text-muted-foreground">
            Changed: {entry.changed.join(", ")}
          </p>
        ) : null}
        {entry.rollbackAvailable ? (
          <button
            type="button"
            onClick={() => onRollback(entry)}
            disabled={rollbackPending || rollbackDisabled || sessionBusy}
            className="mt-2 inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw aria-hidden="true" size={12} />
            Roll back
          </button>
        ) : (
          <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
            {entry.rollbackReason ?? "This Studio action cannot be safely rolled back here."}
          </p>
        )}
      </article>
    </li>
  );
}

export default function TimelinePanel({
  studioId,
  sessionBusy,
  onClose,
}: {
  studioId: string | null;
  sessionBusy: boolean;
  onClose: () => void;
}) {
  const { entries, error, isLoading } = useTimeline();
  const [confirming, setConfirming] = useState<TimelineEntry | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [rolledBack, setRolledBack] = useState<Set<string>>(() => new Set());
  const [rollbackError, setRollbackError] = useState<string | null>(null);

  async function rollback(entry: TimelineEntry) {
    if (!studioId || !entry.rollbackAvailable || pendingId || sessionBusy) return;
    setPendingId(entry.id);
    setRollbackError(null);
    try {
      await desktop.rollbackStudioScriptChange(studioId, entry.id);
      setRolledBack((current) => new Set(current).add(entry.id));
      setConfirming(null);
    } catch (cause) {
      setRollbackError(
        cause instanceof Error ? cause.message : "The script could not be rolled back.",
      );
    } finally {
      setPendingId(null);
    }
  }

  return (
    <aside className="flex w-72 shrink-0 flex-col bg-sidebar" aria-label="AI change timeline">
      <header className="flex h-11 shrink-0 items-center justify-between px-3">
        <h2 className="text-sm font-medium text-muted-foreground">Change timeline</h2>
        <button
          type="button"
          onClick={onClose}
          className="flex h-6 w-6 items-center justify-center rounded text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Close change timeline"
        >
          <X aria-hidden="true" size={14} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <p className="mb-3 text-[10px] leading-4 text-muted-foreground">
          Rollback is limited to verified script edits that have not changed since. Snapshots stay
          in memory only while BloxBot is running.
        </p>
        {rollbackError ? (
          <div
            role="alert"
            className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive"
          >
            {rollbackError}
          </div>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 p-2 text-xs text-destructive"
          >
            Could not load the change timeline: {error.message}
          </p>
        ) : isLoading ? (
          <p className="py-6 text-center text-xs text-muted-foreground">Loading changes…</p>
        ) : entries.length === 0 ? (
          <div className="flex h-40 flex-col items-center justify-center text-center">
            <Clock3 aria-hidden="true" size={18} className="text-muted-foreground" />
            <p className="mt-2 text-xs font-medium">No Studio changes yet</p>
            <p className="mt-1 max-w-52 text-[11px] leading-4 text-muted-foreground">
              Successful Studio tool calls in this conversation will appear here.
            </p>
          </div>
        ) : (
          <ol className="pt-1">
            {entries.map((entry) => (
              <TimelineCard
                key={entry.id}
                entry={entry}
                onRollback={setConfirming}
                rollbackPending={pendingId === entry.id}
                rollbackDisabled={rolledBack.has(entry.id)}
                sessionBusy={sessionBusy}
              />
            ))}
          </ol>
        )}
      </div>
      {confirming ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !pendingId) setConfirming(null);
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="timeline-rollback-title"
            aria-describedby="timeline-rollback-description"
            className="animate-scale-in w-full max-w-sm rounded-xl border bg-card p-5 text-card-foreground shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                aria-hidden="true"
                size={18}
                className="mt-0.5 shrink-0 text-amber-600"
              />
              <div>
                <h3 id="timeline-rollback-title" className="text-sm font-semibold">
                  Roll back this script edit?
                </h3>
                <p
                  id="timeline-rollback-description"
                  className="mt-1 break-words text-xs leading-5 text-muted-foreground"
                >
                  BloxBot will restore the captured source for <code>{confirming.path}</code> only
                  if Studio confirms it has not changed since this edit.
                </p>
                {rollbackError ? (
                  <p role="alert" className="mt-2 text-xs text-destructive">
                    {rollbackError}
                  </p>
                ) : null}
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirming(null)}
                disabled={!!pendingId}
                className="rounded-md border px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void rollback(confirming)}
                disabled={!!pendingId || !studioId || sessionBusy || rolledBack.has(confirming.id)}
                className="inline-flex items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs font-medium text-background hover:opacity-85 disabled:opacity-50"
              >
                {pendingId ? (
                  <RotateCcw aria-hidden="true" size={12} className="animate-spin" />
                ) : (
                  <Check aria-hidden="true" size={12} />
                )}
                {pendingId ? "Verifying and restoring…" : "Confirm rollback"}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </aside>
  );
}
