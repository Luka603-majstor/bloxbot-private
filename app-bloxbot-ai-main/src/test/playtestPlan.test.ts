import { describe, expect, it } from "vitest";
import type { Message, Part } from "@/lib/opencode/types";
import { buildPlaytestHistory, formatPlaytestPrompt, parsePlaytestPlan } from "@/lib/playtestPlan";

describe("playtest plan helpers", () => {
  it("validates and normalizes a complete plan", () => {
    expect(
      parsePlaytestPlan({
        goal: " Test combat ",
        steps: [" Join arena "],
        watchFor: ["Lag"],
        successCriteria: ["No errors"],
      }),
    ).toEqual({
      goal: "Test combat",
      steps: ["Join arena"],
      watchFor: ["Lag"],
      successCriteria: ["No errors"],
    });
  });

  it("rejects incomplete structured output", () => {
    expect(() => parsePlaytestPlan({ goal: "Test", steps: [] })).toThrow("incomplete");
  });

  it("includes text-only chat context and formats a normal agent prompt", () => {
    const history = buildPlaytestHistory([
      {
        info: { role: "user" } as Message,
        parts: [{ type: "text", text: "Build a shop" } as Part],
      },
      {
        info: { role: "assistant" } as Message,
        parts: [{ type: "text", text: "Shop built" } as Part],
      },
    ]);
    expect(history).toContain("User: Build a shop");
    const prompt = formatPlaytestPrompt(
      {
        goal: "Verify shop",
        steps: ["Buy item"],
        watchFor: ["Errors"],
        successCriteria: ["Item granted"],
      },
      [
        {
          id: "shop-exists",
          description: "Shop UI exists at the target path.",
          status: "verified",
        },
        {
          id: "purchase-works",
          description: "Purchase grants the selected item.",
          status: "needs_user_playtest",
        },
      ],
    );
    expect(prompt).toContain(
      "Run this playtest in the currently connected Roblox Studio experience",
    );
    expect(prompt).toContain("1. Buy item");
    expect(prompt).toContain("[verified] shop-exists");
    expect(prompt).toContain("[needs_user_playtest] purchase-works");
    expect(prompt).toContain("do not claim a check passed without observing it");
    expect(prompt).toContain("update the task pipeline");
    expect(prompt).toContain("Pass, Fail, or Not testable");
    expect(prompt).toContain("stop play mode if you started it");
    expect(prompt).toContain("DEVICE AND ACCESSIBILITY MATRIX");
    expect(prompt).toContain("mark Not testable");
  });
});
