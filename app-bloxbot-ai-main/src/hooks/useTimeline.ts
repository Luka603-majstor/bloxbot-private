import { useQuery, useQueryClient } from "@tanstack/react-query";

import { fetchMessages } from "@/hooks/useMessages";
import { isStudioTool } from "@/lib/aiTracing";
import type { Part, ToolPart } from "@/lib/opencode/types";
import { qk } from "@/lib/queryKeys";
import type { MessagesCache } from "@/lib/sseDispatch";
import { useActiveSession } from "@/providers/ActiveSessionProvider";
import { useOpenCodeClient } from "@/providers/OpenCodeClientProvider";

export type TimelineAction = "created" | "modified" | "renamed" | "deleted" | "other";

export interface TimelineEntry {
  id: string;
  tool: string;
  action: TimelineAction;
  path: string;
  changed: string[];
  timestamp: number;
  input: Record<string, unknown>;
  output: string;
  rollbackAvailable: boolean;
  rollbackReason?: string;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toolMetadata(part: ToolPart): Record<string, unknown> {
  if (part.state.status === "completed") return part.state.metadata;
  return {};
}

function targetPath(input: Record<string, unknown>): string {
  for (const key of ["script_path", "path", "target_path", "instance_path", "target"]) {
    const value = stringValue(input[key]);
    if (value) return value;
  }
  return "Studio project";
}

function changedItems(tool: string, input: Record<string, unknown>): string[] {
  const changes = new Set<string>();
  const normalizedTool = tool.toLowerCase();
  if (normalizedTool.includes("multi_edit")) changes.add("Script source");
  for (const key of ["properties", "attributes"]) {
    if (isRecord(input[key])) {
      for (const name of Object.keys(input[key]))
        changes.add(`${key === "properties" ? "Property" : "Attribute"}: ${name}`);
    }
  }
  for (const key of ["property", "attribute"]) {
    const name = stringValue(input[key]);
    if (name) changes.add(`${key === "property" ? "Property" : "Attribute"}: ${name}`);
  }
  if (Array.isArray(input.edits) && input.edits.length > 0) {
    changes.add(`${input.edits.length} edit${input.edits.length === 1 ? "" : "s"}`);
  }
  return [...changes].slice(0, 8);
}

function getAction(tool: string, metadata: Record<string, unknown>): TimelineAction {
  const action = metadata.action;
  if (
    action === "created" ||
    action === "modified" ||
    action === "renamed" ||
    action === "deleted"
  ) {
    return action;
  }
  const normalized = tool.toLowerCase();
  if (normalized.includes("create") || normalized.includes("insert")) return "created";
  if (normalized.includes("delete") || normalized.includes("remove")) return "deleted";
  if (normalized.includes("rename")) return "renamed";
  if (normalized.includes("edit") || normalized.includes("set") || normalized.includes("update")) {
    return "modified";
  }
  return "other";
}

function asTimelineEntry(part: ToolPart): TimelineEntry | null {
  if (part.state.status !== "completed" || !isStudioTool(part.tool, part.state.input)) return null;
  const metadata = toolMetadata(part);
  const timeline = metadata.bloxbotTimeline;
  const details = isRecord(timeline) ? timeline : {};
  const input = part.state.input;
  return {
    id: stringValue(details.id) ?? part.callID,
    tool: part.tool,
    action: getAction(part.tool, details),
    path: stringValue(details.path) ?? targetPath(input),
    changed: changedItems(part.tool, input),
    timestamp:
      typeof details.timestamp === "number" && Number.isFinite(details.timestamp)
        ? details.timestamp
        : part.state.time.end,
    input,
    output: part.state.output,
    rollbackAvailable: details.rollbackAvailable === true && typeof details.id === "string",
    rollbackReason: stringValue(details.rollbackReason),
  };
}

export function studioTimelineEntries(parts: readonly Part[]): TimelineEntry[] {
  return parts
    .filter((part): part is ToolPart => part.type === "tool")
    .map(asTimelineEntry)
    .filter((entry): entry is TimelineEntry => entry !== null)
    .sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id));
}

function timelineFromCache(cache: MessagesCache | undefined): TimelineEntry[] {
  if (!cache) return [];
  return studioTimelineEntries(
    cache.messageIds.flatMap((messageID) => cache.messagesById[messageID]?.parts ?? []),
  );
}

export function useTimeline(): {
  entries: TimelineEntry[];
  isLoading: boolean;
  error: Error | null;
} {
  const { activeSessionId } = useActiveSession();
  const { client, ready } = useOpenCodeClient();
  const queryClient = useQueryClient();
  const query = useQuery<MessagesCache, Error, TimelineEntry[]>({
    queryKey: activeSessionId ? qk.messages(activeSessionId) : ["__timeline_noop__"],
    queryFn: () =>
      client && activeSessionId
        ? fetchMessages(client, queryClient, activeSessionId)
        : Promise.resolve({ messageIds: [], messagesById: {} }),
    enabled: ready && !!client && !!activeSessionId,
    select: timelineFromCache,
  });
  return {
    entries: query.data ?? [],
    isLoading: query.isLoading,
    error: query.error,
  };
}
