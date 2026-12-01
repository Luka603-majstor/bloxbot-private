import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectMemory from "@/components/ProjectMemory";

const project = vi.hoisted(() => ({
  selected: { key: "studio-a", label: "Test Place", placeId: "123" } as {
    key: string;
    label: string;
    placeId: string;
  } | null,
}));

vi.mock("@/providers/StudioTargetProvider", () => ({
  useStudioTargetOptional: () => ({ selected: project.selected }),
}));

beforeEach(() => {
  localStorage.clear();
  project.selected = { key: "studio-a", label: "Test Place", placeId: "123" };
});

describe("ProjectMemory", () => {
  it("saves the guide and anti-pattern list for the selected place", async () => {
    render(<ProjectMemory />);

    fireEvent.change(screen.getByRole("textbox", { name: "Game Style Guide" }), {
      target: { value: "A bright, playful world." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));

    await waitFor(() => {
      expect(
        JSON.parse(localStorage.getItem("bloxbot-project-memory:v1:place%3A123") ?? "{}"),
      ).toMatchObject({ gameStyleGuide: "A bright, playful world." });
    });
    expect(screen.getByText("Saved for this project")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Architecture Map" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Architecture Map" }), {
      target: { value: "RoundService owns round state." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    await waitFor(() => {
      expect(
        JSON.parse(localStorage.getItem("bloxbot-project-memory:v1:place%3A123") ?? "{}"),
      ).toMatchObject({ architectureMap: "RoundService owns round state." });
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Source or evidence (optional)" }), {
      target: { value: "ServerScriptService/RoundService, checked in Studio" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "I checked this against the current project" }),
    );
    await waitFor(() => {
      const saved = JSON.parse(
        localStorage.getItem("bloxbot-project-memory:v1:place%3A123") ?? "{}",
      );
      expect(saved.freshness.architectureMap.source).toBe(
        "ServerScriptService/RoundService, checked in Studio",
      );
      expect(saved.freshness.architectureMap.verifiedAt).toEqual(expect.any(Number));
    });

    fireEvent.click(screen.getByRole("tab", { name: "Anti-Patterns / Don't Do This" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New anti-pattern" }), {
      target: { value: "Do not put server scripts in Workspace." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));

    await waitFor(() => {
      expect(
        JSON.parse(localStorage.getItem("bloxbot-project-memory:v1:place%3A123") ?? "{}"),
      ).toMatchObject({
        gameStyleGuide: "A bright, playful world.",
        antiPatterns: ["Do not put server scripts in Workspace."],
      });
    });
  });
});
