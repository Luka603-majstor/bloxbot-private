export interface QueuedPromptImage {
  mime: string;
  url: string;
  filename: string;
}

export interface QueuedPrompt {
  id: string;
  sessionID: string;
  text: string;
  images?: QueuedPromptImage[];
  studioTargetReference: string | null;
  enqueuedAt: number;
  status: "queued" | "sending" | "failed";
  error?: string;
}

export type PromptQueueAction =
  | { type: "enqueue"; prompt: QueuedPrompt }
  | { type: "start"; id: string }
  | { type: "sent"; id: string }
  | { type: "failed"; id: string; error: string }
  | { type: "retry"; id: string }
  | { type: "remove"; id: string };

export function promptQueueReducer(
  queue: readonly QueuedPrompt[],
  action: PromptQueueAction,
): QueuedPrompt[] {
  switch (action.type) {
    case "enqueue":
      return [...queue, action.prompt];
    case "start":
      return queue.map((prompt) =>
        prompt.id === action.id && prompt.status === "queued"
          ? { ...prompt, status: "sending", error: undefined }
          : prompt,
      );
    case "sent":
    case "remove":
      return queue.filter((prompt) => prompt.id !== action.id);
    case "failed":
      return queue.map((prompt) =>
        prompt.id === action.id
          ? { ...prompt, status: "failed", error: action.error }
          : prompt,
      );
    case "retry":
      return queue.map((prompt) =>
        prompt.id === action.id && prompt.status === "failed"
          ? { ...prompt, status: "queued", error: undefined }
          : prompt,
      );
  }
}

export function nextQueuedPrompt(
  queue: readonly QueuedPrompt[],
  sessionID: string,
): QueuedPrompt | null {
  const first = queue.find((prompt) => prompt.sessionID === sessionID);
  return first?.status === "queued" ? first : null;
}
