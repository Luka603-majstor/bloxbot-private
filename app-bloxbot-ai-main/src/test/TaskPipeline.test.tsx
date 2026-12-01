import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pipeline: null as unknown,
  sessionStatus: { type: "idle" } as { type: string; attempt?: number; message?: string },
  decideAssetInsertion: vi.fn().mockResolvedValue(true),
  listPendingStudioScriptReviews: vi.fn().mockResolvedValue([]),
  getStudioBuildPlan: vi.fn().mockResolvedValue(null),
  resumeWorkflow: vi.fn(),
}));

vi.mock("@/hooks/useTaskPipeline", () => ({
  useTaskPipeline: () => mocks.pipeline,
}));
vi.mock("@/hooks/mutations/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: mocks.resumeWorkflow, isPending: false }),
}));
vi.mock("@/hooks/useSessionStatuses", () => ({
  useSessionStatus: () => mocks.sessionStatus,
}));
vi.mock("@/providers/ActiveSessionProvider", () => ({
  useActiveSession: () => ({ activeSessionId: "session-1" }),
}));
vi.mock("@/providers/StudioTargetProvider", () => ({
  useStudioTargetOptional: () => ({ selected: { key: "studio-1" } }),
}));
vi.mock("@/lib/desktop", () => ({
  desktop: {
    decideStudioAssetInsertion: mocks.decideAssetInsertion,
    listPendingStudioScriptReviews: mocks.listPendingStudioScriptReviews,
    getStudioBuildPlan: mocks.getStudioBuildPlan,
  },
}));

import TaskPipeline from "@/components/TaskPipeline";
import type { TaskPipeline as TaskPipelineState } from "@/hooks/useTaskPipeline";

const fixture: TaskPipelineState = {
  completed: 1,
  completedChecks: 1,
  totalChecks: 2,
  progress: 50,
  activeTaskIndex: 1,
  activeTask: {
    id: "1:Inject service script",
    title: "Inject service script",
    status: "in-progress",
    reportedStatus: "in-progress",
    priority: "high",
    touchedAssets: ["ServerScriptService.TwinService"],
    safety: "verification",
    assetVerifications: [],
  },
  activeTool: {
    name: "roblox-studio_multi_edit",
    status: "running",
    input: { script_path: "ServerScriptService.TwinService" },
  },
  testEvidence: [
    { id: "capture-1", toolName: "screen_capture", status: "completed", startedAt: 123 },
  ],
  documentationReceipts: [],
  assetProvenance: [],
  assetInsertionApprovals: [],
  turnKey: "turn-1",
  blueprint: null,
  criterionValidations: [],
  tasks: [
    {
      id: "0:Create model",
      title: "Create model",
      status: "completed",
      reportedStatus: "completed",
      priority: "medium",
      touchedAssets: ["Workspace.Twin"],
      safety: "safe",
      assetVerifications: [],
    },
    {
      id: "1:Inject service script",
      title: "Inject service script",
      status: "in-progress",
      reportedStatus: "in-progress",
      priority: "high",
      touchedAssets: ["ServerScriptService.TwinService"],
      safety: "verification",
      assetVerifications: [],
    },
  ],
};

describe("TaskPipeline", () => {
  beforeEach(() => {
    mocks.pipeline = fixture;
    mocks.sessionStatus = { type: "idle" };
    mocks.decideAssetInsertion.mockClear();
    mocks.decideAssetInsertion.mockResolvedValue(true);
    mocks.getStudioBuildPlan.mockReset();
    mocks.getStudioBuildPlan.mockResolvedValue(null);
    mocks.resumeWorkflow.mockClear();
  });

  it("uses the saved Studio plan as the visible task list and displays recorded check evidence", async () => {
    mocks.getStudioBuildPlan.mockResolvedValue({
      projectKey: "place:1",
      tasks: [{ id: "verify", title: "Broker verification step", status: "in_progress" }],
      requiredChecks: ["Roblox-aware Luau"],
      checkResults: [
        {
          checkId: "Roblox-aware Luau",
          toolName: "bloxbot_check_luau",
          status: "pass",
          evidence: "No diagnostics reported.",
          recordedAt: 123,
        },
      ],
      updatedAt: 123,
    });
    render(<TaskPipeline />);

    expect(await screen.findByText("Broker verification step")).toBeInTheDocument();
    expect(screen.queryByText("Create model")).not.toBeInTheDocument();
    expect(screen.getByText("Pass")).toBeInTheDocument();
    expect(screen.getByText("No diagnostics reported.")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();
  });

  it("shows a progress summary and expands the observable, safety-labelled checklist", () => {
    render(<TaskPipeline />);

    expect(screen.getByText("Task pipeline")).toBeInTheDocument();
    expect(screen.getByText("Running roblox-studio_multi_edit")).toBeInTheDocument();
    expect(
      screen.getByText("50% resolved. 1 of 2 checks. Expand to view build details."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: "Build and acceptance progress" }),
    ).toHaveAttribute("aria-valuenow", "50");

    fireEvent.click(screen.getByText("Task pipeline"));

    expect(screen.getByText("Step 1:")).toBeInTheDocument();
    expect(screen.getByText("Create model")).toBeInTheDocument();
    expect(screen.getByText("Inject service script")).toBeInTheDocument();
    expect(screen.getByText("Safe change")).toBeInTheDocument();
    expect(screen.getByText("Needs verification")).toBeInTheDocument();
    expect(screen.getByText("Assets: ServerScriptService.TwinService")).toBeInTheDocument();
    expect(screen.getByText("Observed Studio test activity")).toBeInTheDocument();
    expect(screen.getByText("Call completed")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Tool calls show what was observed, not an automatic test pass/fail verdict.",
      ),
    ).toBeInTheDocument();
  });

  it("does not render a pipeline when the assistant has not created tasks", () => {
    mocks.pipeline = null;
    const { container } = render(<TaskPipeline />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows a reminder while multi-step work is busy but the assistant has not created tasks", () => {
    mocks.pipeline = null;
    mocks.sessionStatus = { type: "busy" };
    render(<TaskPipeline />);

    expect(screen.getByText("Checklist not created yet")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("before project changes");
  });

  it("offers a safe resume prompt for a saved workflow from another turn", () => {
    mocks.pipeline = {
      ...fixture,
      turnKey: "turn-2",
      tasks: [],
      activeTask: null,
      activeTaskIndex: -1,
      activeTool: null,
      workflowRuns: [
        {
          id: "place:123:turn-1",
          turnKey: "turn-1",
          updatedAt: 1_700_000_000_000,
          tasks: [{ id: "inspect", title: "Inspect the place", status: "completed" }],
          evidence: [{ id: "play", label: "start_stop_play test activity", status: "completed" }],
        },
      ],
    };
    render(<TaskPipeline />);
    fireEvent.click(screen.getByText("Task pipeline"));

    expect(screen.getByText(/Saved status is historical/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Resume saved workflow" }));
    expect(mocks.resumeWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("tool activity only; not a pass result"),
      }),
    );
  });

  it("shows documentation receipts and requires a one-shot explicit asset decision", async () => {
    mocks.pipeline = {
      ...fixture,
      tasks: [],
      activeTask: null,
      activeTaskIndex: -1,
      activeTool: null,
      testEvidence: [],
      documentationReceipts: [
        {
          id: "docs-1",
          status: "completed",
          url: "https://create.roblox.com/docs/reference/engine/classes/DataStoreService",
          officialRobloxDocs: true,
          excerpt: "The fetched API excerpt.",
          startedAt: 123,
        },
      ],
      assetProvenance: [
        {
          id: "insert-1",
          action: "insert",
          status: "running",
          assetId: "123",
          studioId: "studio-1",
          licensingEvidenceReturned: false,
          excerpt: "",
          startedAt: 124,
        },
      ],
      assetInsertionApprovals: [
        { id: "insert-1", assetId: "123", studioId: "studio-1", status: "running" },
      ],
    };
    render(<TaskPipeline />);
    fireEvent.click(screen.getByText("Task pipeline"));

    expect(screen.getByText("Fetched from official Roblox docs")).toBeInTheDocument();
    expect(screen.getByText("The fetched API excerpt.")).toBeInTheDocument();
    expect(screen.getByText(/No licensing evidence was present/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve one insertion" }));

    await waitFor(() =>
      expect(mocks.decideAssetInsertion).toHaveBeenCalledWith("studio-1", "123", true),
    );
  });

  it("shows a clear TLS retry state in the compact pipeline header", () => {
    mocks.sessionStatus = {
      type: "retry",
      attempt: 2,
      message: "EPROTO: The TLS handshake failed. Does the server speak TLS on this port?",
    };
    render(<TaskPipeline />);

    expect(screen.getByText("Provider connection failed · attempt 2")).toBeInTheDocument();
    expect(screen.getByText(/Check the selected provider’s API URL/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveClass("col-span-3");
  });

  it("keeps a reported-complete task open while its blueprint target is unresolved", () => {
    const blockedTask = {
      ...fixture.tasks[0],
      status: "in-progress" as const,
      reportedStatus: "completed" as const,
      assetVerifications: [
        {
          id: "arena-script",
          name: "Arena service",
          path: "ServerScriptService.ArenaService",
          className: "Script",
          status: "unresolved" as const,
          reason: "Path not found in Studio.",
        },
      ],
    };
    mocks.pipeline = {
      ...fixture,
      completed: 0,
      completedChecks: 0,
      totalChecks: 1,
      progress: 0,
      activeTaskIndex: 0,
      activeTask: blockedTask,
      tasks: [blockedTask],
      blueprint: {
        coreGameplayLoop: "Fight, earn points, repeat.",
        zones: [],
        playerRoutes: [],
        dependencies: [],
        visualRequirements: [],
        assetList: [
          {
            id: "arena-script",
            name: "Arena service",
            className: "Script",
            path: "ServerScriptService.ArenaService",
            task: "Create model",
          },
        ],
        acceptanceCriteria: [],
      },
      criterionValidations: [],
    };

    render(<TaskPipeline />);
    fireEvent.click(screen.getByText("Task pipeline"));

    expect(screen.getByText("Waiting for Studio path verification")).toBeInTheDocument();
    expect(document.querySelector('[title="Path not found in Studio."]')).not.toBeNull();
    expect(screen.getByText("Game blueprint")).toBeInTheDocument();
    expect(screen.getAllByText("ServerScriptService.ArenaService")).toHaveLength(2);
  });
});
