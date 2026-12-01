import { describe, expect, it } from "vitest";
import {
  classifyBuildCheckResult,
  sourceDiff,
  validateBuildPlanInput,
} from "../../electron/visual-engine/ProductionWorkflowTools";

describe("production workflow tools", () => {
  it("builds a complete review diff with shared context", () => {
    expect(sourceDiff("before\nkeep\nafter", "before\nchanged\nkeep\nafter")).toBe(
      "@@ -1,3 +1,4 @@\n before\n+changed\n keep\n after",
    );
  });

  it("rejects duplicate or malformed task IDs before recording a plan", () => {
    expect(() =>
      validateBuildPlanInput({
        studio_id: "studio-1",
        project_key: "place:1",
        tasks: [
          { id: "inspect", title: "Inspect" },
          { id: "inspect", title: "Inspect again" },
        ],
        required_checks: ["analysis"],
      }),
    ).toThrow("duplicate ID");
  });

  it("records new tasks as pending and de-duplicates required checks", () => {
    expect(
      validateBuildPlanInput({
        studio_id: "studio-1",
        project_key: "place:1",
        tasks: [{ id: "inspect", title: "Inspect the live project" }],
        required_checks: ["playtest", "playtest"],
      }),
    ).toEqual({
      studioId: "studio-1",
      projectKey: "place:1",
      tasks: [{ id: "inspect", title: "Inspect the live project", status: "pending" }],
      requiredChecks: ["playtest"],
    });
  });

  it("only passes a Roblox-aware analyzer result with no diagnostics", () => {
    const result = (value: unknown) => ({
      content: [{ type: "text" as const, text: JSON.stringify(value) }],
    });
    expect(
      classifyBuildCheckResult(
        "bloxbot_check_luau",
        result({ status: "no_diagnostics", robloxTypesConfigured: true }),
      ),
    ).toBe("pass");
    expect(
      classifyBuildCheckResult(
        "bloxbot_check_luau",
        result({ status: "no_diagnostics", robloxTypesConfigured: false }),
      ),
    ).toBe("not_testable");
    expect(classifyBuildCheckResult("get_console_output", result({ status: "pass" }))).toBe(
      "not_testable",
    );
  });
});
