import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAssetManagerStatus: vi.fn(),
  startAssetManager: vi.fn(),
  listRecoverableAssetTasks: vi.fn(),
  listAssetTasks: vi.fn(),
  resumeAssetTask: vi.fn(),
}));

vi.mock("@/lib/desktop", () => ({
  desktop: mocks,
}));

import GenerationRecoveryBanner from "@/components/GenerationRecoveryBanner";
import type { AssetTask } from "@/types/desktop";

const interruptedTask: AssetTask = {
  id: "a".repeat(32),
  kind: "world.plan",
  name: "Electric Open World",
  status: "interrupted",
  progress: 0.45,
  message: "Interrupted",
  route: "deterministic-world-planner",
  agent_id: "world-ai",
  depends_on: [],
  result: null,
  error: "Service stopped",
  request: {
    kind: "world.plan",
    name: "Electric Open World",
    parameters: { seed: 7 },
  },
  resumable: true,
  checkpoint: {
    task_id: "a".repeat(32),
    sequence: 4,
    progress: 0.45,
    message: "World planning: checking road connectivity.",
    created_at: "2026-11-06T14:00:00+00:00",
  },
  checkpoints: [],
  created_at: "2026-11-06T13:00:00+00:00",
  updated_at: "2026-11-06T14:00:00+00:00",
};

function renderRecoveryBanner() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <GenerationRecoveryBanner />
    </QueryClientProvider>,
  );
}

describe("GenerationRecoveryBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, "bloxbot", { configurable: true, value: {} });
    mocks.getAssetManagerStatus.mockResolvedValue({
      state: "running",
      message: "Ready",
      pythonAvailable: true,
    });
    mocks.startAssetManager.mockResolvedValue({
      state: "running",
      message: "Ready",
      pythonAvailable: true,
    });
    mocks.listRecoverableAssetTasks.mockResolvedValue([interruptedTask]);
    mocks.listAssetTasks.mockResolvedValue([interruptedTask]);
    mocks.resumeAssetTask.mockResolvedValue({ ...interruptedTask, status: "queued" });
  });

  it("shows a prominent continue button but never resumes without a click", async () => {
    renderRecoveryBanner();

    expect(await screen.findByText("GENERATION INTERRUPTED")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "CONTINUE GENERATION" })).toBeInTheDocument();
    expect(mocks.resumeAssetTask).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("View saved progress"));
    expect(
      await screen.findByText(/World planning: checking road connectivity/),
    ).toBeInTheDocument();
    expect(screen.getByText(/"seed": 7/)).toBeInTheDocument();
  });

  it("resumes only after explicit approval and keeps dismiss separate from deletion", async () => {
    mocks.listRecoverableAssetTasks.mockResolvedValueOnce([interruptedTask]).mockResolvedValue([]);
    renderRecoveryBanner();

    fireEvent.click(await screen.findByRole("button", { name: "CONTINUE GENERATION" }));
    await waitFor(() => expect(mocks.resumeAssetTask).toHaveBeenCalledWith(interruptedTask.id));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "CONTINUE GENERATION" })).not.toBeInTheDocument(),
    );
    expect(mocks.resumeAssetTask).toHaveBeenCalledTimes(1);
  });

  it("dismisses the notice without deleting saved recovery data", async () => {
    renderRecoveryBanner();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Dismiss recovery notice without deleting saved progress",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "CONTINUE GENERATION" })).not.toBeInTheDocument(),
    );
    expect(mocks.resumeAssetTask).not.toHaveBeenCalled();
  });
});
