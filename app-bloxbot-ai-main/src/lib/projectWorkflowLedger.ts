export type WorkflowRecordedStatus = "pending" | "in-progress" | "completed";
export type WorkflowEvidenceStatus = "pending" | "running" | "completed" | "failed";

export interface ProjectWorkflowTask {
  id: string;
  title: string;
  status: WorkflowRecordedStatus;
}

export interface ProjectWorkflowEvidence {
  id: string;
  label: string;
  status: WorkflowEvidenceStatus;
}

export interface ProjectWorkflowRun {
  id: string;
  turnKey: string;
  updatedAt: number;
  tasks: ProjectWorkflowTask[];
  evidence: ProjectWorkflowEvidence[];
}

const MAX_RUNS = 12;
const MAX_TASKS = 100;
const MAX_EVIDENCE = 100;
const MAX_TEXT = 2_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseTasks(value: unknown): ProjectWorkflowTask[] {
  if (!Array.isArray(value) || value.length > MAX_TASKS) {
    throw new Error("Saved workflow tasks have an invalid format.");
  }
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      entry.id.length > 200 ||
      typeof entry.title !== "string" ||
      entry.title.length > MAX_TEXT ||
      (entry.status !== "pending" && entry.status !== "in-progress" && entry.status !== "completed")
    ) {
      throw new Error("Saved workflow task contains invalid values.");
    }
    return { id: entry.id, title: entry.title, status: entry.status };
  });
}

function parseEvidence(value: unknown): ProjectWorkflowEvidence[] {
  if (!Array.isArray(value) || value.length > MAX_EVIDENCE) {
    throw new Error("Saved workflow evidence has an invalid format.");
  }
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      entry.id.length > 200 ||
      typeof entry.label !== "string" ||
      entry.label.length > MAX_TEXT ||
      (entry.status !== "pending" &&
        entry.status !== "running" &&
        entry.status !== "completed" &&
        entry.status !== "failed")
    ) {
      throw new Error("Saved workflow evidence contains invalid values.");
    }
    return { id: entry.id, label: entry.label, status: entry.status };
  });
}

export function readProjectWorkflowLedger(raw: string | null): {
  runs: ProjectWorkflowRun[];
  error: string | null;
} {
  if (raw === null) return { runs: [], error: null };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.runs)) {
      throw new Error("Saved workflow ledger has an invalid format.");
    }
    if (parsed.runs.length > MAX_RUNS) {
      throw new Error("Saved workflow ledger contains too many runs.");
    }
    const runs = parsed.runs.map((entry): ProjectWorkflowRun => {
      if (
        !isRecord(entry) ||
        typeof entry.id !== "string" ||
        entry.id.length > 200 ||
        typeof entry.turnKey !== "string" ||
        entry.turnKey.length > 200 ||
        typeof entry.updatedAt !== "number" ||
        !Number.isFinite(entry.updatedAt) ||
        entry.updatedAt < 0 ||
        entry.updatedAt > 8_640_000_000_000_000
      ) {
        throw new Error("Saved workflow run contains invalid values.");
      }
      return {
        id: entry.id,
        turnKey: entry.turnKey,
        updatedAt: entry.updatedAt,
        tasks: parseTasks(entry.tasks),
        evidence: parseEvidence(entry.evidence),
      };
    });
    return { runs, error: null };
  } catch (error) {
    return {
      runs: [],
      error:
        error instanceof Error
          ? `Couldn't load saved workflow: ${error.message}`
          : "Couldn't load saved workflow.",
    };
  }
}

export function recordProjectWorkflowRun(
  existingRuns: readonly ProjectWorkflowRun[],
  run: ProjectWorkflowRun,
): ProjectWorkflowRun[] {
  if (run.tasks.length > MAX_TASKS || run.evidence.length > MAX_EVIDENCE) {
    throw new Error("Workflow snapshot exceeds the supported size.");
  }
  const updatedRuns = [run, ...existingRuns.filter((existing) => existing.turnKey !== run.turnKey)];
  return updatedRuns.slice(0, MAX_RUNS);
}

export function projectWorkflowResumePrompt(run: ProjectWorkflowRun): string {
  const tasks = run.tasks.length
    ? run.tasks.map((task, index) => `${index + 1}. [${task.status}] ${task.title}`).join("\n")
    : "No ordered tasks were saved.";
  const evidence = run.evidence.length
    ? run.evidence
        .map((item) => `- ${item.label}: ${item.status} (tool activity only; not a pass result)`)
        .join("\n")
    : "No tool evidence was saved.";
  return [
    "Resume this saved Roblox production workflow, but treat the ledger as historical context, not proof that the current project still matches it.",
    `Saved run updated ${new Date(run.updatedAt).toISOString()}.`,
    "First inspect the current Studio target and relevant project state, compare it with these notes, and recreate/update the ordered todowrite checklist before any project-changing or test action.",
    "Continue only from the first still-valid incomplete step. Re-run checks whose evidence is only a tool-call record; do not treat completed tool calls as passing tests. Preview changes and obtain approval where the workflow requires it. Report any mismatch or unsupported stage.",
    `Saved tasks:\n${tasks}`,
    `Saved evidence:\n${evidence}`,
  ].join("\n\n");
}
