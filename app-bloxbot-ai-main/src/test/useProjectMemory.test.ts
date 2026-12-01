import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({
  selected: null as { key: string; label: string; placeId?: string | null } | null,
}));

vi.mock("@/providers/StudioTargetProvider", () => ({
  useStudioTargetOptional: () => ({ selected: project.selected }),
}));

import { projectMemorySystemContext, useProjectMemory } from "@/hooks/useProjectMemory";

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
      architectureMap:
        "RoundService owns round state; RoundUpdate is a server-to-client RemoteEvent.",
      designDecisions: "Keep rounds short for casual play sessions.",
      knownConstraints: "Support mobile devices and preserve existing place paths.",
      antiPatterns: ["Do not use deprecated body movers"],
    };

    act(() => result.current.save(memory));

    expect(result.current.memory).toMatchObject(memory);
    expect(result.current.systemContext).toContain("Cozy low-poly island");
    expect(result.current.systemContext).toContain("RoundService owns round state");
    expect(result.current.systemContext).toContain("Freshness: not verified.");
    expect(result.current.systemContext).toContain("potentially stale");
    expect(result.current.systemContext).toContain("Do not use deprecated body movers");

    project.selected = { key: "studio-b", label: "Place B", placeId: "456" };
    rerender();
    await waitFor(() =>
      expect(result.current.memory).toMatchObject({
        gameStyleGuide: "",
        codingConventions: "",
        architectureMap: "",
        designDecisions: "",
        knownConstraints: "",
        antiPatterns: [],
      }),
    );

    project.selected = { key: "studio-a-new-session", label: "Place A", placeId: "123" };
    rerender();
    await waitFor(() => expect(result.current.memory).toMatchObject(memory));
  });

  it("records provenance and marks notes stale after the freshness interval", () => {
    const checkedAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
    const context = projectMemorySystemContext({
      gameStyleGuide: "",
      codingConventions: "",
      architectureMap: "RoundService owns round state.",
      designDecisions: "",
      knownConstraints: "",
      antiPatterns: [],
      freshness: {
        gameStyleGuide: { source: "", verifiedAt: null },
        codingConventions: { source: "", verifiedAt: null },
        architectureMap: { source: "ServerScriptService/RoundService", verifiedAt: checkedAt },
        designDecisions: { source: "", verifiedAt: null },
        knownConstraints: { source: "", verifiedAt: null },
        antiPatterns: { source: "", verifiedAt: null },
      },
    });

    expect(context).toContain("ServerScriptService/RoundService");
    expect(context).toContain("stale; re-check before relying on it");
  });

  it("reports invalid stored data instead of silently overwriting it", () => {
    localStorage.setItem("bloxbot-project-memory:v1:place%3A123", "{");
    const { result } = renderHook(() => useProjectMemory());

    expect(result.current.error).toContain("Couldn't load project memory");
    expect(result.current.memory.gameStyleGuide).toBe("");
  });

  it("loads existing project memory with empty defaults for new architecture fields", async () => {
    localStorage.setItem(
      "bloxbot-project-memory:v1:place%3A123",
      JSON.stringify({
        gameStyleGuide: "Existing style",
        codingConventions: "Existing conventions",
        antiPatterns: [],
      }),
    );
    const { result } = renderHook(() => useProjectMemory());

    await waitFor(() =>
      expect(result.current.memory).toMatchObject({
        gameStyleGuide: "Existing style",
        codingConventions: "Existing conventions",
        architectureMap: "",
        designDecisions: "",
        knownConstraints: "",
      }),
    );
  });

  it("does not allow saving without a selected Studio project", () => {
    project.selected = null;
    const { result } = renderHook(() => useProjectMemory());

    expect(() =>
      result.current.save({
        gameStyleGuide: "",
        codingConventions: "",
        architectureMap: "",
        designDecisions: "",
        knownConstraints: "",
        antiPatterns: [],
      }),
    ).toThrow("Choose a Roblox Studio project");
  });
});
