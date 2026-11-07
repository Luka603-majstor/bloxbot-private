import { studioTimelineEntries } from "@/hooks/useTimeline";
import type { ToolPart } from "@/lib/opencode/types";

function completedTool(overrides: Partial<ToolPart> = {}): ToolPart {
  return {
    id: "part-1",
    sessionID: "session-1",
    messageID: "message-1",
    type: "tool",
    callID: "call-1",
    tool: "roblox-studio_multi_edit",
    state: {
      status: "completed",
      input: { studio_id: "studio-1", script_path: "game.Workspace.Script" },
      output: "Updated script",
      title: "multi_edit",
      metadata: {},
      time: { start: 10, end: 20 },
    },
    ...overrides,
  };
}

describe("studioTimelineEntries", () => {
  it("uses verified broker metadata to expose a rollback-capable script edit", () => {
    const entry = studioTimelineEntries([
      completedTool({
        state: {
          status: "completed",
          input: { studio_id: "studio-1", script_path: "game.Workspace.Script" },
          output: "Updated script",
          title: "multi_edit",
          metadata: {
            bloxbotTimeline: {
              id: "rollback-1",
              action: "modified",
              path: "game.Workspace.Script",
              timestamp: 15,
              rollbackAvailable: true,
            },
          },
          time: { start: 10, end: 20 },
        },
      }),
    ]);

    expect(entry).toHaveLength(1);
    expect(entry[0]).toMatchObject({
      id: "rollback-1",
      action: "modified",
      path: "game.Workspace.Script",
      timestamp: 15,
      rollbackAvailable: true,
    });
  });

  it("keeps successful Studio calls visible but non-rollbackable without broker snapshots", () => {
    const entry = studioTimelineEntries([completedTool()])[0];

    expect(entry).toMatchObject({
      id: "call-1",
      action: "modified",
      path: "game.Workspace.Script",
      rollbackAvailable: false,
    });
  });

  it("omits failed calls and non-Studio tools", () => {
    const failed = completedTool({
      state: {
        status: "error",
        input: {},
        error: "failed",
        time: { start: 10, end: 20 },
      },
    });
    const localTool = completedTool({
      tool: "read",
      state: {
        status: "completed",
        input: {},
        output: "file",
        title: "read",
        metadata: {},
        time: { start: 10, end: 20 },
      },
    });

    expect(studioTimelineEntries([failed, localTool])).toEqual([]);
  });
});
