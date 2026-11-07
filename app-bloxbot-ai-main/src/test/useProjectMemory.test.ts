import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({
  selected: null as { key: string; label: string; placeId?: string | null } | null,
}));

vi.mock("@/providers/StudioTargetProvider", () => ({
  useStudioTargetOptional: () => ({ selected: project.selected }),
}));

import { useProjectMemory } from "@/hooks/useProjectMemory";

describe("useProjectMemory", () => {
  beforeEach(() => {
    localStorage.clear();
    project.selected = { key: "studio-a", label: "Place A", placeId: "123" };
  });

  it("persists separate memory for each place and builds system context", async () => {
    const { result, rerender } = renderHook(() => useProjectMemory());
    const memory = {
      gameStyleGuide: "Cozy low-poly island",
      codingConventions: "Keep server logic in ServerScriptService",
      antiPatterns: ["Do not use deprecated body movers"],
    };

    act(() => result.current.save(memory));

    expect(result.current.memory).toEqual(memory);
    expect(result.current.systemContext).toContain("Cozy low-poly island");
    expect(result.current.systemContext).toContain("Do not use deprecated body movers");

    project.selected = { key: "studio-b", label: "Place B", placeId: "456" };
    rerender();
    await waitFor(() =>
      expect(result.current.memory).toEqual({
        gameStyleGuide: "",
        codingConventions: "",
        antiPatterns: [],
      }),
    );

    project.selected = { key: "studio-a-new-session", label: "Place A", placeId: "123" };
    rerender();
    await waitFor(() => expect(result.current.memory).toEqual(memory));
  });

  it("reports invalid stored data instead of silently overwriting it", () => {
    localStorage.setItem("bloxbot-project-memory:v1:place%3A123", "{");
    const { result } = renderHook(() => useProjectMemory());

    expect(result.current.error).toContain("Couldn't load project memory");
    expect(result.current.memory.gameStyleGuide).toBe("");
  });

  it("does not allow saving without a selected Studio project", () => {
    project.selected = null;
    const { result } = renderHook(() => useProjectMemory());

    expect(() =>
      result.current.save({
        gameStyleGuide: "",
        codingConventions: "",
        antiPatterns: [],
      }),
    ).toThrow("Choose a Roblox Studio project");
  });
});
