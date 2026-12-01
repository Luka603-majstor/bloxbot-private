import { createTaskPipeline, holdPipelineForFreshVerification } from "@/hooks/useTaskPipeline";
import type { ExplorerNode, ExplorerTree } from "@/lib/explorer";
import type { GameBlueprint } from "@/lib/gameBlueprint";
import type { Part, Todo, ToolPart } from "@/lib/opencode/types";

const latestTodos: Todo[] = [
  { content: "Set Part Transparency property to 0.4", status: "in_progress", priority: "medium" },
  { content: "Move the model into Workspace", status: "pending", priority: "high" },
  { content: "Delete the old test script", status: "completed", priority: "low" },
];

function toolPart(
  name: string,
  status: "completed" | "running" | "pending",
  input: Record<string, unknown> = {},
  time = 110,
  metadata: Record<string, unknown> = {},
  output = "ok",
): ToolPart {
  return {
    id: `${name}-${time}`,
    sessionID: "session-1",
    messageID: "assistant-1",
    type: "tool",
    callID: `call-${name}-${time}`,
    tool: name,
    state:
      status === "completed"
        ? {
            status,
            input,
            output,
            title: name,
            metadata,
            time: { start: time, end: time + 1 },
          }
        : status === "running"
          ? {
              status,
              input,
              title: name,
              time: { start: time },
            }
          : { status, input, raw: "" },
  };
}

describe("createTaskPipeline", () => {
  it("calculates progress, task safety and touched assets from the active turn", () => {
    const parts: Part[] = [
      toolPart("todowrite", "completed", {}, 105, { todos: latestTodos }),
      toolPart(
        "roblox-studio_set_property",
        "completed",
        { instance_path: "Workspace.Part", property: "Transparency" },
        110,
      ),
    ];

    expect(createTaskPipeline(latestTodos, parts, 100)).toMatchObject({
      completed: 1,
      progress: 33,
      activeTaskIndex: 0,
      activeTask: {
        title: "Set Part Transparency property to 0.4",
        status: "in-progress",
        safety: "safe",
        touchedAssets: ["Workspace.Part"],
      },
      tasks: [
        { safety: "safe" },
        { safety: "verification" },
        { safety: "risky", status: "completed" },
      ],
    });
  });

  it("raises the active step's safety marker when a risky tool is executing", () => {
    const todos: Todo[] = [
      { content: "Set a property on the model", status: "in_progress", priority: "medium" },
    ];
    const parts = [
      toolPart("roblox-studio_execute_luau", "running", { studio_id: "studio-1" }, 120),
    ];

    expect(createTaskPipeline(todos, parts, 100)?.activeTask).toMatchObject({
      safety: "risky",
    });
    expect(createTaskPipeline(todos, parts, 100)?.activeTool).toMatchObject({
      status: "running",
      name: "roblox-studio_execute_luau",
    });
  });

  it("shows a running tool before queued pending tools", () => {
    const todos: Todo[] = [{ content: "Build the map", status: "in_progress", priority: "medium" }];
    const parts = [
      toolPart("running_action", "running", {}, 120),
      toolPart("queued_action", "pending", {}, 0),
    ];

    expect(createTaskPipeline(todos, parts, 100)?.activeTool).toMatchObject({
      name: "running_action",
      status: "running",
    });
  });

  it("keeps actual Studio test-tool calls visible without treating them as passed tests", () => {
    const evidence = toolPart("screen_capture", "completed", { studio_id: "studio-1" }, 120);
    const pipeline = createTaskPipeline([], [evidence], 100);

    expect(pipeline).toMatchObject({
      tasks: [],
      testEvidence: [
        {
          toolName: "screen_capture",
          status: "completed",
          startedAt: 120,
        },
      ],
    });
  });

  it("records official-doc receipts and asset provenance without inferring license approval", () => {
    const docs = toolPart(
      "http_get",
      "completed",
      { url: "https://create.roblox.com/docs/reference/engine/classes/DataStoreService" },
      120,
      {},
      "DataStoreService reference excerpt",
    );
    const search = toolPart(
      "search_asset",
      "completed",
      { keyword: "castle" },
      121,
      {},
      "id=123 name=Castle creator=Builder license not listed",
    );
    const insertion = toolPart(
      "insert_asset",
      "running",
      { studio_id: "studio-1", asset_id: 123 },
      122,
    );
    const pipeline = createTaskPipeline([], [docs, search, insertion], 100);

    expect(pipeline).toMatchObject({
      documentationReceipts: [
        {
          officialRobloxDocs: true,
          url: "https://create.roblox.com/docs/reference/engine/classes/DataStoreService",
          excerpt: "DataStoreService reference excerpt",
        },
      ],
      assetProvenance: [
        {
          action: "search",
          licensingEvidenceReturned: true,
          excerpt: expect.stringContaining("123"),
        },
        { action: "insert", assetId: "123", status: "running" },
      ],
      assetInsertionApprovals: [{ assetId: "123", studioId: "studio-1", status: "running" }],
    });
  });

  it("omits cancelled todos and returns no active step when all remaining steps are complete", () => {
    const todos: Todo[] = [
      { content: "Old step", status: "cancelled", priority: "low" },
      { content: "Verified build", status: "completed", priority: "medium" },
    ];
    const pipeline = createTaskPipeline(todos, [], 0);

    expect(pipeline).toMatchObject({
      completed: 1,
      progress: 100,
      activeTask: null,
      activeTaskIndex: -1,
      tasks: [{ title: "Verified build", status: "completed" }],
    });
  });

  it("does not show a pipeline until the assistant creates task steps", () => {
    expect(createTaskPipeline([], [], 0)).toBeNull();
  });

  it("holds completed tasks until their blueprint paths verify in the synchronized tree", () => {
    const todos: Todo[] = [{ content: "Build cave", status: "completed", priority: "high" }];
    const blueprint: GameBlueprint = {
      coreGameplayLoop: "Explore and collect.",
      zones: [],
      playerRoutes: [],
      dependencies: [],
      visualRequirements: [],
      assetList: [
        {
          id: "cave",
          name: "Cave",
          className: "Model",
          path: "Workspace.Cave",
          task: "Build cave",
        },
      ],
      acceptanceCriteria: [
        {
          id: "cave-exists",
          description: "Cave model exists.",
          verification: "studio",
          assetIds: ["cave"],
        },
        {
          id: "cave-playable",
          description: "Cave is reachable.",
          verification: "playtest",
          assetIds: ["cave"],
        },
      ],
    };
    const pending = createTaskPipeline(todos, [], 0, blueprint);
    expect(pending).toMatchObject({
      completed: 0,
      progress: 0,
      tasks: [{ status: "in-progress", reportedStatus: "completed" }],
      criterionValidations: [
        { criterion: { id: "cave-exists" }, status: "unresolved" },
        { criterion: { id: "cave-playable" }, status: "needs_user_playtest" },
      ],
    });

    const cave: ExplorerNode = {
      id: "Workspace.Cave",
      name: "Cave",
      className: "Model",
      path: "Workspace.Cave",
      hasChildren: false,
      children: [],
    };
    const workspace: ExplorerNode = {
      id: "Workspace",
      name: "Workspace",
      className: "Workspace",
      path: "Workspace",
      hasChildren: true,
      children: [cave],
    };
    const tree: ExplorerTree = {
      placeName: "Test place",
      roots: [workspace],
      byId: new Map([
        [workspace.id as string, workspace],
        [cave.id as string, cave],
      ]),
    };

    const verified = createTaskPipeline(todos, [], 0, blueprint, tree);
    expect(verified).toMatchObject({
      completed: 1,
      completedChecks: 2,
      totalChecks: 3,
      progress: 67,
      tasks: [{ status: "completed", assetVerifications: [{ status: "verified" }] }],
      criterionValidations: [
        { criterion: { id: "cave-exists" }, status: "verified" },
        { criterion: { id: "cave-playable" }, status: "needs_user_playtest" },
      ],
    });
    if (!verified) throw new Error("Expected a pipeline.");
    expect(holdPipelineForFreshVerification(verified)).toMatchObject({
      completed: 0,
      completedChecks: 0,
      progress: 0,
      tasks: [{ status: "in-progress", reportedStatus: "completed" }],
      criterionValidations: [
        { criterion: { id: "cave-exists" }, status: "unresolved" },
        { criterion: { id: "cave-playable" }, status: "needs_user_playtest" },
      ],
    });
  });
});
