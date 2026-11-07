import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pipeline: null as unknown,
  sessionStatus: { type: "idle" } as { type: string; attempt?: number; message?: string },
}));

vi.mock("@/hooks/useTaskPipeline", () => ({
  useTaskPipeline: () => mocks.pipeline,
}));
vi.mock("@/hooks/useSessionStatuses", () => ({
  useSessionStatus: () => mocks.sessionStatus,
}));
vi.mock("@/providers/ActiveSessionProvider", () => ({
  useActiveSession: () => ({ activeSessionId: "session-1" }),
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
  });

  it("does not render a pipeline when the assistant has not created tasks", () => {
    mocks.pipeline = null;
    const { container } = render(<TaskPipeline />);

    expect(container).toBeEmptyDOMElement();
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
