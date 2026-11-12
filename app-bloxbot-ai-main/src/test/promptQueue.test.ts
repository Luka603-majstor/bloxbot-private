import { describe, expect, it } from "vitest";

import {
  nextQueuedPrompt,
  promptQueueReducer,
  type QueuedPrompt,
} from "../lib/promptQueue";

function prompt(id: string, sessionID = "session-a"): QueuedPrompt {
  return {
    id,
    sessionID,
    text: id,
    studioTargetReference: null,
    enqueuedAt: 1,
    status: "queued",
  };
}

describe("prompt queue", () => {
  it("sends prompts in FIFO order and keeps separate sessions isolated", () => {
    const queue = [
      prompt("first"),
      prompt("other-session", "session-b"),
      prompt("second"),
    ];
    expect(nextQueuedPrompt(queue, "session-a")?.id).toBe("first");
    expect(nextQueuedPrompt(queue, "session-b")?.id).toBe("other-session");
    expect(promptQueueReducer(queue, { type: "sent", id: "first" })[1]?.id).toBe("second");
  });

  it("holds the queue on failure until the failed prompt is retried or removed", () => {
    const queue = [prompt("first"), prompt("second")];
    const failed = promptQueueReducer(queue, {
      type: "failed",
      id: "first",
      error: "provider unavailable",
    });
    expect(nextQueuedPrompt(failed, "session-a")).toBeNull();
    expect(promptQueueReducer(failed, { type: "retry", id: "first" })[0]?.status).toBe("queued");
    expect(promptQueueReducer(failed, { type: "remove", id: "first" })[0]?.id).toBe("second");
  });
});
