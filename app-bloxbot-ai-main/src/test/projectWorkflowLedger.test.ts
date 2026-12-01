import { describe, expect, it } from "vitest";
import {
  type ProjectWorkflowRun,
  projectWorkflowResumePrompt,
  readProjectWorkflowLedger,
  recordProjectWorkflowRun,
} from "@/lib/projectWorkflowLedger";

const run: ProjectWorkflowRun = {
  id: "place:123:turn-1",
  turnKey: "turn-1",
  updatedAt: 1_700_000_000_000,
  tasks: [{ id: "inspect", title: "Inspect the current place", status: "completed" }],
  evidence: [{ id: "play", label: "start_stop_play test activity", status: "completed" }],
};

describe("project workflow ledger", () => {
  it("loads saved runs and reports malformed snapshots without silently accepting them", () => {
    expect(readProjectWorkflowLedger(JSON.stringify({ version: 1, runs: [run] }))).toEqual({
      runs: [run],
      error: null,
    });
    const invalid = readProjectWorkflowLedger("{");
    expect(invalid.runs).toEqual([]);
    expect(invalid.error).toMatch(/^Couldn't load saved workflow:/);
  });

  it("replaces a run for the same turn and keeps newer runs first", () => {
    const updated = { ...run, updatedAt: run.updatedAt + 1 };
    expect(recordProjectWorkflowRun([run], updated)).toEqual([updated]);
    expect(recordProjectWorkflowRun([run], { ...run, turnKey: "turn-2" })).toHaveLength(2);
  });

  it("resumes as historical context and requires fresh inspection and checks", () => {
    const prompt = projectWorkflowResumePrompt(run);
    expect(prompt).toContain("historical context");
    expect(prompt).toContain("inspect the current Studio target");
    expect(prompt).toContain("tool activity only; not a pass result");
    expect(prompt).toContain("recreate/update the ordered todowrite checklist");
  });
});
