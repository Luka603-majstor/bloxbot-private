import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { fetchMessages } from "@/hooks/useMessages";
import { useTodos } from "@/hooks/useTodos";
import {
  type ExplorerPathVerification,
  type ExplorerTree,
  verifyExplorerPath,
} from "@/lib/explorer";
import {
  type GameBlueprint,
  type GameBlueprintCriterion,
  gameBlueprintFromMessages,
} from "@/lib/gameBlueprint";
import { todosFromToolMetadata } from "@/lib/opencode/messages";
import type { Part, Todo, ToolPart } from "@/lib/opencode/types";
import {
  type ProjectWorkflowRun,
  readProjectWorkflowLedger,
  recordProjectWorkflowRun,
} from "@/lib/projectWorkflowLedger";
import { qk } from "@/lib/queryKeys";
import type { MessagesCache } from "@/lib/sseDispatch";
import { useActiveSession } from "@/providers/ActiveSessionProvider";
import { useExplorerTree } from "@/providers/ExplorerReferenceProvider";
import { useOpenCodeClient } from "@/providers/OpenCodeClientProvider";
import { useStudioTargetOptional } from "@/providers/StudioTargetProvider";

export type PipelineTaskStatus = "pending" | "in-progress" | "completed";
export type PipelineSafety = "safe" | "verification" | "risky";

export interface PipelineTask {
  id: string;
  title: string;
  status: PipelineTaskStatus;
  reportedStatus: PipelineTaskStatus;
  priority: string;
  touchedAssets: string[];
  safety: PipelineSafety;
  assetVerifications: PipelineAssetVerification[];
  isBlueprintVerification?: boolean;
}

export interface PipelineAssetVerification {
  id: string;
  name: string;
  path: string;
  className: string;
  status: "verified" | "unresolved";
  reason: string;
}

export interface PipelineCriterionValidation {
  criterion: GameBlueprintCriterion;
  status: "verified" | "needs_user_playtest" | "unresolved";
}

export interface PipelineToolActivity {
  name: string;
  input: Record<string, unknown>;
  status: "pending" | "running";
}

export interface PipelineTestEvidence {
  id: string;
  toolName: string;
  status: "pending" | "running" | "completed" | "failed";
  startedAt: number;
}

export interface PipelineDocumentationReceipt {
  id: string;
  status: "pending" | "running" | "completed" | "failed";
  url: string | null;
  officialRobloxDocs: boolean;
  excerpt: string;
  startedAt: number;
}

export interface PipelineAssetProvenanceReceipt {
  id: string;
  action: "search" | "insert";
  status: "pending" | "running" | "completed" | "failed";
  assetId: string | null;
  studioId: string | null;
  licensingEvidenceReturned: boolean;
  excerpt: string;
  startedAt: number;
}

export interface PipelineAssetInsertionApproval {
  id: string;
  assetId: string | null;
  studioId: string | null;
  status: "pending" | "running";
}

export interface TaskPipeline {
  tasks: PipelineTask[];
  completed: number;
  completedChecks: number;
  totalChecks: number;
  progress: number;
  activeTask: PipelineTask | null;
  activeTaskIndex: number;
  activeTool: PipelineToolActivity | null;
  testEvidence: PipelineTestEvidence[];
  documentationReceipts: PipelineDocumentationReceipt[];
  assetProvenance: PipelineAssetProvenanceReceipt[];
  assetInsertionApprovals: PipelineAssetInsertionApproval[];
  turnKey: string;
  blueprint: GameBlueprint | null;
  criterionValidations: PipelineCriterionValidation[];
  verificationSyncError?: string | null;
  verificationSyncing?: boolean;
  retryVerification?: () => void;
  workflowRuns?: ProjectWorkflowRun[];
  workflowError?: string | null;
}

const SAFETY_PATTERNS = {
  risky:
    /\b(delete|destroy|remove|wipe|reset|overwrite|replace|rewrite|migrate|experimental|core framework|data loss)\b/i,
  propertyWrite:
    /\b(set|change|adjust|update|modify|tune)\b.{0,40}\b(property|properties|color|colour|transparency|anchored|can.?collide|value|attribute)\b/i,
  structural:
    /\b(reparent|move|restructure|refactor|architecture|hierarchy|model structure|rename|reorganize)\b/i,
};

function classifyTaskSafety(content: string): PipelineSafety {
  if (SAFETY_PATTERNS.risky.test(content)) return "risky";
  if (SAFETY_PATTERNS.structural.test(content)) return "verification";
  if (SAFETY_PATTERNS.propertyWrite.test(content)) return "safe";
  return "verification";
}

function todoStatus(status: string): PipelineTaskStatus | null {
  if (status === "pending") return "pending";
  if (status === "in_progress" || status === "in-progress") return "in-progress";
  if (status === "completed") return "completed";
  return null;
}

function asToolPart(part: Part): part is ToolPart {
  return part.type === "tool";
}

function partTime(part: ToolPart): number {
  if (part.state.status === "pending") return Number.MAX_SAFE_INTEGER;
  return part.state.time.start;
}

function toolName(part: ToolPart): string {
  const state = part.state;
  return state.status === "running" && state.title ? state.title : part.tool;
}

function baseName(tool: string): string {
  return tool.replace(/^mcp_[^_]+_/, "").toLowerCase();
}

function matchingToolName(tool: string, expected: string): boolean {
  const name = tool.toLowerCase();
  return name === expected || name.endsWith(`_${expected}`) || name.endsWith(`-${expected}`);
}

function stateStatus(part: ToolPart): "pending" | "running" | "completed" | "failed" {
  if (part.state.status === "error") return "failed";
  return part.state.status;
}

function partOutput(part: ToolPart): string {
  if (part.state.status === "completed") return part.state.output;
  if (part.state.status === "error") return part.state.error;
  return "";
}

function shortExcerpt(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 600);
}

function reportedUrl(input: Record<string, unknown>): {
  url: string | null;
  officialRobloxDocs: boolean;
} {
  const rawUrl = [input.url, input.uri, input.source_url].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  if (!rawUrl) return { url: null, officialRobloxDocs: false };
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password) {
      return { url: rawUrl.slice(0, 2_048), officialRobloxDocs: false };
    }
    return {
      url: url.href.slice(0, 2_048),
      officialRobloxDocs:
        url.hostname === "create.roblox.com" &&
        (url.pathname === "/docs" || url.pathname.startsWith("/docs/")),
    };
  } catch {
    return { url: rawUrl.slice(0, 2_048), officialRobloxDocs: false };
  }
}

function inputAssetId(input: Record<string, unknown>): string | null {
  const raw = input.asset_id ?? input.assetId ?? input.assetID ?? input.id;
  const value = typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : raw;
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) ? value : null;
}

function productionEvidence(
  parts: readonly Part[],
  latestUserTimestamp: number,
): {
  documentationReceipts: PipelineDocumentationReceipt[];
  assetProvenance: PipelineAssetProvenanceReceipt[];
  assetInsertionApprovals: PipelineAssetInsertionApproval[];
} {
  const tools = parts.filter(asToolPart).filter((part) => partTime(part) >= latestUserTimestamp);
  const documentationReceipts = tools
    .filter((part) => matchingToolName(part.tool, "http_get"))
    .map((part): PipelineDocumentationReceipt => {
      const source = reportedUrl(part.state.input);
      return {
        id: part.callID,
        status: stateStatus(part),
        ...source,
        excerpt: shortExcerpt(partOutput(part)),
        startedAt: partTime(part),
      };
    });
  const assetProvenance = tools
    .filter(
      (part) =>
        matchingToolName(part.tool, "search_asset") || matchingToolName(part.tool, "insert_asset"),
    )
    .map((part): PipelineAssetProvenanceReceipt => {
      const excerpt = shortExcerpt(partOutput(part));
      const action = matchingToolName(part.tool, "search_asset") ? "search" : "insert";
      return {
        id: part.callID,
        action,
        status: stateStatus(part),
        assetId: inputAssetId(part.state.input),
        studioId:
          typeof part.state.input.studio_id === "string" ? part.state.input.studio_id : null,
        licensingEvidenceReturned: /\b(licen[cs]e|usage rights?|copyright|attribution)\b/i.test(
          excerpt,
        ),
        excerpt,
        startedAt: partTime(part),
      };
    });
  const assetInsertionApprovals = tools
    .filter(
      (part) =>
        matchingToolName(part.tool, "insert_asset") &&
        (part.state.status === "pending" || part.state.status === "running"),
    )
    .map(
      (part): PipelineAssetInsertionApproval => ({
        id: part.callID,
        assetId: inputAssetId(part.state.input),
        studioId:
          typeof part.state.input.studio_id === "string" ? part.state.input.studio_id : null,
        status: part.state.status === "pending" ? "pending" : "running",
      }),
    );
  return { documentationReceipts, assetProvenance, assetInsertionApprovals };
}

function assetPaths(input: Record<string, unknown>): string[] {
  const paths = new Set<string>();
  const assetKeys = [
    "path",
    "filePath",
    "file_path",
    "script_path",
    "target_path",
    "instance_path",
    "object_path",
    "instance",
    "target",
  ];
  for (const key of assetKeys) {
    const value = input[key];
    if (typeof value !== "string") continue;
    const path = value.trim();
    if (path.length > 0 && path.length <= 2048) paths.add(path);
  }
  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      if (edit === null || typeof edit !== "object" || Array.isArray(edit)) continue;
      const record = edit as Record<string, unknown>;
      for (const key of ["path", "filePath", "script_path", "target_path"]) {
        const path = record[key];
        if (typeof path === "string" && path.trim().length > 0 && path.length <= 2048) {
          paths.add(path.trim());
        }
      }
    }
  }
  return [...paths].slice(0, 8);
}

function actionSafety(activity: PipelineToolActivity | null): PipelineSafety | null {
  if (!activity) return null;
  const tool = baseName(activity.name);
  const inputSummary = Object.entries(activity.input)
    .filter(([key]) => /action|operation|property|attribute|class|type/i.test(key))
    .map(([key, value]) => `${key} ${typeof value === "string" ? value : ""}`)
    .join(" ");
  if (
    /(^|[_-])(delete|destroy|remove|clear)([_-]|$)/i.test(tool) ||
    tool.includes("execute_luau") ||
    SAFETY_PATTERNS.risky.test(inputSummary)
  ) {
    return "risky";
  }
  if (/\b(move|parent|rename|create|insert|multi_edit)\b/i.test(tool)) return "verification";
  if (/\b(set_property|property_set|set_attribute|attribute_set)\b/i.test(tool)) return "safe";
  return null;
}

function currentTool(
  parts: readonly Part[],
  latestUserTimestamp: number,
): PipelineToolActivity | null {
  const tools = parts
    .filter(asToolPart)
    .filter(
      (part) =>
        (part.state.status === "pending" || part.state.status === "running") &&
        partTime(part) >= latestUserTimestamp &&
        baseName(part.tool) !== "todowrite",
    )
    .sort((left, right) => {
      const runningFirst =
        Number(right.state.status === "running") - Number(left.state.status === "running");
      return runningFirst || partTime(right) - partTime(left);
    });
  const part = tools[0];
  if (!part || part.state.status === "completed" || part.state.status === "error") return null;
  return {
    name: toolName(part),
    input: part.state.input,
    status: part.state.status,
  };
}

function todoUpdate(part: ToolPart): Todo[] | null {
  if (baseName(part.tool) !== "todowrite" || part.state.status !== "completed") return null;
  return todosFromToolMetadata(part.state.metadata);
}

const PLAYTEST_TOOL_NAMES = new Set([
  "get_studio_state",
  "start_stop_play",
  "get_console_output",
  "screen_capture",
  "character_navigation",
  "user_keyboard_input",
  "user_mouse_input",
]);

function playtestEvidence(
  parts: readonly Part[],
  latestUserTimestamp: number,
): PipelineTestEvidence[] {
  return parts
    .filter(asToolPart)
    .filter(
      (part) =>
        PLAYTEST_TOOL_NAMES.has(baseName(part.tool)) && partTime(part) >= latestUserTimestamp,
    )
    .map(
      (part): PipelineTestEvidence => ({
        id: part.callID,
        toolName: baseName(part.tool),
        status:
          part.state.status === "error"
            ? "failed"
            : part.state.status === "completed"
              ? "completed"
              : part.state.status,
        startedAt: partTime(part),
      }),
    )
    .sort((left, right) => left.startedAt - right.startedAt);
}

function mutableTaskId(todos: readonly Todo[]): string | null {
  const active = todos.find((todo) => todoStatus(todo.status) === "in-progress");
  return active ? taskIdentity(active.content, todos.indexOf(active)) : null;
}

function taskIdentity(title: string, index: number): string {
  return `${index}:${title}`;
}

function taskKey(title: string): string {
  return title
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function createTaskPipeline(
  todos: readonly Todo[],
  parts: readonly Part[],
  latestUserTimestamp: number,
  blueprint: GameBlueprint | null = null,
  tree: ExplorerTree | null = null,
  verifyPath?: (path: string, className: string) => ExplorerPathVerification,
  turnKey = String(latestUserTimestamp),
): TaskPipeline | null {
  const activeTool = currentTool(parts, latestUserTimestamp);
  const evidence = playtestEvidence(parts, latestUserTimestamp);
  const productionReceipts = productionEvidence(parts, latestUserTimestamp);
  const currentTodos = todos
    .map((todo, index) => ({ todo, index }))
    .filter(({ todo }) => todoStatus(todo.status) !== null);
  if (
    currentTodos.length === 0 &&
    !blueprint &&
    evidence.length === 0 &&
    productionReceipts.documentationReceipts.length === 0 &&
    productionReceipts.assetProvenance.length === 0
  ) {
    return null;
  }

  const assetsByTask = new Map<string, Set<string>>();
  let observedTodos = [...todos];
  const toolParts = parts
    .filter(asToolPart)
    .filter((part) => part.state.status !== "pending" && partTime(part) >= latestUserTimestamp)
    .sort((left, right) => partTime(left) - partTime(right));
  for (const part of toolParts) {
    const update = todoUpdate(part);
    if (update) {
      observedTodos = update;
      continue;
    }
    const taskId = mutableTaskId(observedTodos);
    if (!taskId) continue;
    const state = part.state;
    const input = state.input;
    const paths = assetPaths(input);
    if (paths.length === 0) continue;
    const assets = assetsByTask.get(taskId) ?? new Set<string>();
    for (const path of paths) assets.add(path);
    assetsByTask.set(taskId, assets);
  }

  const tasks: PipelineTask[] = currentTodos.map(({ todo, index }) => {
    const status = todoStatus(todo.status);
    const title = todo.content.trim() || `Step ${index + 1}`;
    const assets = (blueprint?.assetList ?? []).filter(
      (asset) => taskKey(asset.task) === taskKey(title),
    );
    const assetVerifications = assets.map((asset) => {
      const result = verifyPath
        ? verifyPath(asset.path, asset.className)
        : verifyExplorerPath(tree, asset.path, asset.className);
      return {
        id: asset.id,
        name: asset.name,
        path: asset.path,
        className: asset.className,
        status: result.verified ? ("verified" as const) : ("unresolved" as const),
        reason: result.reason,
      };
    });
    const reportedStatus = status ?? "pending";
    const waitingForVerification =
      reportedStatus === "completed" &&
      assetVerifications.some((asset) => asset.status !== "verified");
    return {
      id: taskIdentity(todo.content, index),
      title,
      status: waitingForVerification ? "in-progress" : reportedStatus,
      reportedStatus,
      priority: todo.priority,
      touchedAssets: [...(assetsByTask.get(taskIdentity(todo.content, index)) ?? [])],
      safety: classifyTaskSafety(title),
      assetVerifications,
    };
  });
  const mappedAssets = new Set(
    tasks.flatMap((task) => task.assetVerifications.map((asset) => asset.id)),
  );
  for (const asset of blueprint?.assetList ?? []) {
    if (mappedAssets.has(asset.id)) continue;
    const result = verifyPath
      ? verifyPath(asset.path, asset.className)
      : verifyExplorerPath(tree, asset.path, asset.className);
    const verified = result.verified;
    tasks.push({
      id: `blueprint:${asset.id}`,
      title: `Verify target: ${asset.name}`,
      status: verified ? "completed" : "in-progress",
      reportedStatus: verified ? "completed" : "in-progress",
      priority: "medium",
      touchedAssets: [asset.path],
      safety: "verification",
      assetVerifications: [
        {
          id: asset.id,
          name: asset.name,
          path: asset.path,
          className: asset.className,
          status: verified ? "verified" : "unresolved",
          reason: result.reason,
        },
      ],
      isBlueprintVerification: true,
    });
  }
  const verificationsByAsset = new Map(
    tasks.flatMap((task) =>
      task.assetVerifications.map((verification) => [verification.id, verification] as const),
    ),
  );
  const criterionValidations: PipelineCriterionValidation[] = (
    blueprint?.acceptanceCriteria ?? []
  ).map((criterion) => {
    if (criterion.verification === "playtest") {
      return { criterion, status: "needs_user_playtest" };
    }
    const assetVerifications = criterion.assetIds.map((id) => verificationsByAsset.get(id));
    const allVerified =
      assetVerifications.length > 0 &&
      assetVerifications.every((verification) => verification?.status === "verified");
    return { criterion, status: allVerified ? "verified" : "unresolved" };
  });
  const completed = tasks.filter((task) => task.status === "completed").length;
  const completedChecks =
    completed +
    criterionValidations.filter((validation) => validation.status === "verified").length;
  const totalChecks = tasks.length + criterionValidations.length;
  const activeTaskIndex = tasks.findIndex((task) => task.status === "in-progress");
  const pendingTaskIndex = tasks.findIndex((task) => task.status === "pending");
  const selectedIndex = activeTaskIndex >= 0 ? activeTaskIndex : pendingTaskIndex;
  const selectedTask = tasks[selectedIndex] ?? null;
  if (selectedTask && activeTool) {
    const toolRisk = actionSafety(activeTool);
    if (toolRisk === "risky" || (toolRisk === "verification" && selectedTask.safety === "safe")) {
      selectedTask.safety = toolRisk;
    }
  }
  return {
    tasks,
    completed,
    completedChecks,
    totalChecks,
    progress: totalChecks === 0 ? 0 : Math.round((completedChecks / totalChecks) * 100),
    activeTask: selectedTask,
    activeTaskIndex: selectedTask ? selectedIndex : -1,
    activeTool,
    testEvidence: evidence,
    ...productionReceipts,
    turnKey,
    blueprint,
    criterionValidations,
  };
}

export function holdPipelineForFreshVerification(pipeline: TaskPipeline): TaskPipeline {
  const tasks = pipeline.tasks.map((task) =>
    task.reportedStatus === "completed" && task.assetVerifications.length > 0
      ? {
          ...task,
          status: "in-progress" as const,
          assetVerifications: task.assetVerifications.map((asset) => ({
            ...asset,
            status: "unresolved" as const,
            reason: "Waiting for a fresh Studio sync before confirming completion.",
          })),
        }
      : task,
  );
  const criterionValidations = pipeline.criterionValidations.map((validation) =>
    validation.criterion.verification === "studio"
      ? { ...validation, status: "unresolved" as const }
      : validation,
  );
  const completed = tasks.filter((task) => task.status === "completed").length;
  const completedChecks =
    completed +
    criterionValidations.filter((validation) => validation.status === "verified").length;
  const totalChecks = tasks.length + criterionValidations.length;
  const activeTaskIndex = tasks.findIndex((task) => task.status === "in-progress");
  const pendingTaskIndex = tasks.findIndex((task) => task.status === "pending");
  const selectedIndex = activeTaskIndex >= 0 ? activeTaskIndex : pendingTaskIndex;
  return {
    ...pipeline,
    tasks,
    completed,
    completedChecks,
    totalChecks,
    progress: totalChecks === 0 ? 0 : Math.round((completedChecks / totalChecks) * 100),
    activeTask: tasks[selectedIndex] ?? null,
    activeTaskIndex: selectedIndex >= 0 ? selectedIndex : -1,
    criterionValidations,
  };
}

function pipelineFromCache(
  cache: MessagesCache | undefined,
  todos: readonly Todo[],
  tree: ExplorerTree | null,
  verifyPath: (path: string, className: string) => ExplorerPathVerification,
): TaskPipeline | null {
  if (!cache) return createTaskPipeline(todos, [], 0, null, tree, verifyPath);
  const messages = cache.messageIds
    .map((id) => cache.messagesById[id])
    .filter((message): message is NonNullable<typeof message> => message !== undefined);
  const latestUserTimestamp = messages.reduce(
    (latest, message) =>
      message.info.role === "user" ? Math.max(latest, message.info.time.created) : latest,
    0,
  );
  const userMessages = messages.filter((message) => message.info.role === "user");
  const latestUserMessage = userMessages[userMessages.length - 1];
  const blueprint = gameBlueprintFromMessages(messages, latestUserTimestamp);
  return createTaskPipeline(
    todos,
    messages.flatMap((message) => message.parts),
    latestUserTimestamp,
    blueprint,
    tree,
    verifyPath,
    latestUserMessage?.info.id ?? String(latestUserTimestamp),
  );
}

export function useTaskPipeline(): TaskPipeline | null {
  const { activeSessionId } = useActiveSession();
  const selectedTarget = useStudioTargetOptional()?.selected ?? null;
  const studioId = selectedTarget?.key ?? "";
  const projectKey = selectedTarget?.placeId
    ? `place:${selectedTarget.placeId}`
    : selectedTarget
      ? `studio:${selectedTarget.key}`
      : null;
  const { tree, requestSync, verifyPath, forcedSyncId, syncError, syncing } = useExplorerTree();
  const { client, ready } = useOpenCodeClient();
  const queryClient = useQueryClient();
  const todos = useTodos();
  const query = useQuery<MessagesCache, Error, TaskPipeline | null>({
    queryKey: activeSessionId ? qk.messages(activeSessionId) : ["__task_pipeline_noop__"],
    queryFn: () =>
      client && activeSessionId
        ? fetchMessages(client, queryClient, activeSessionId)
        : Promise.resolve({ messageIds: [], messagesById: {} }),
    enabled: ready && !!client && !!activeSessionId,
    select: (cache) => pipelineFromCache(cache, todos, tree, verifyPath),
  });
  const pipeline = query.data ?? null;
  const nativeTasks = pipeline?.tasks.filter((task) => !task.isBlueprintVerification) ?? [];
  const nativeTasksComplete = nativeTasks.every((task) => task.reportedStatus === "completed");
  const verificationPaths =
    pipeline?.tasks
      .filter(
        (task) =>
          (task.reportedStatus === "completed" ||
            (task.isBlueprintVerification === true && nativeTasksComplete)) &&
          task.assetVerifications.length > 0,
      )
      .flatMap((task) =>
        task.assetVerifications.map((asset) => `${task.id}:${asset.path}:${asset.className}`),
      )
      .sort() ?? [];
  const verificationKey = verificationPaths.length > 0 ? JSON.stringify(verificationPaths) : null;
  const verificationToken =
    activeSessionId && verificationKey
      ? `${activeSessionId}:${studioId}:${pipeline?.turnKey ?? ""}:${verificationKey}`
      : null;
  const [freshVerificationKey, setFreshVerificationKey] = useState<string | null>(null);
  const pendingVerification = useRef<{ key: string; targetSyncId: number } | null>(null);
  const [workflowSnapshot, setWorkflowSnapshot] = useState<{
    projectKey: string | null;
    runs: ProjectWorkflowRun[];
    error: string | null;
  }>({ projectKey: null, runs: [], error: null });
  const [loadedWorkflowProject, setLoadedWorkflowProject] = useState<string | null>(null);
  const retryVerification = useCallback(() => requestSync({ force: true }), [requestSync]);
  useEffect(() => {
    if (!verificationToken || freshVerificationKey === verificationToken) return;
    if (pendingVerification.current?.key === verificationToken) return;
    const targetSyncId = requestSync({ force: true });
    if (targetSyncId !== null) {
      pendingVerification.current = { key: verificationToken, targetSyncId };
    }
  }, [freshVerificationKey, requestSync, verificationToken]);
  useEffect(() => {
    const pending = pendingVerification.current;
    if (
      !verificationToken ||
      pending?.key !== verificationToken ||
      forcedSyncId < pending.targetSyncId
    ) {
      return;
    }
    pendingVerification.current = null;
    setFreshVerificationKey(verificationToken);
  }, [forcedSyncId, verificationToken]);
  const verificationIsFresh = !verificationToken || freshVerificationKey === verificationToken;
  const result = !pipeline
    ? null
    : verificationIsFresh
      ? pipeline
      : holdPipelineForFreshVerification(pipeline);

  useEffect(() => {
    if (!projectKey) {
      setWorkflowSnapshot({ projectKey: null, runs: [], error: null });
      setLoadedWorkflowProject(null);
      return;
    }
    try {
      const saved = readProjectWorkflowLedger(
        window.localStorage.getItem(
          `bloxbot-project-workflow:v1:${encodeURIComponent(projectKey)}`,
        ),
      );
      setWorkflowSnapshot({ projectKey, runs: saved.runs, error: saved.error });
    } catch (error) {
      setWorkflowSnapshot({
        projectKey,
        runs: [],
        error:
          error instanceof Error
            ? `Couldn't load saved workflow: ${error.message}`
            : "Couldn't load saved workflow.",
      });
    }
    setLoadedWorkflowProject(projectKey);
  }, [projectKey]);

  useEffect(() => {
    if (
      !projectKey ||
      loadedWorkflowProject !== projectKey ||
      workflowSnapshot.projectKey !== projectKey ||
      workflowSnapshot.error ||
      !result
    ) {
      return;
    }
    const hasWork =
      result.tasks.length > 0 ||
      result.testEvidence.length > 0 ||
      result.documentationReceipts.length > 0 ||
      result.assetProvenance.length > 0;
    if (!hasWork) return;

    const runData = {
      id: `${projectKey}:${result.turnKey}`.slice(0, 200),
      turnKey: result.turnKey,
      tasks: result.tasks.map(({ id, title, status }) => ({ id, title, status })),
      evidence: [
        ...result.testEvidence.map((item) => ({
          id: item.id,
          label: `${item.toolName} test activity`,
          status: item.status,
        })),
        ...result.documentationReceipts.map((item) => ({
          id: item.id,
          label: item.url ? `Documentation consulted: ${item.url}` : "Documentation lookup",
          status: item.status,
        })),
        ...result.assetProvenance.map((item) => ({
          id: item.id,
          label: item.assetId ? `${item.action} asset ${item.assetId}` : `${item.action} asset`,
          status: item.status,
        })),
      ],
    };
    const priorRun = workflowSnapshot.runs.find((run) => run.turnKey === result.turnKey);
    if (
      priorRun &&
      JSON.stringify({ tasks: priorRun.tasks, evidence: priorRun.evidence }) ===
        JSON.stringify({ tasks: runData.tasks, evidence: runData.evidence })
    ) {
      return;
    }
    try {
      const runs = recordProjectWorkflowRun(workflowSnapshot.runs, {
        ...runData,
        updatedAt: Date.now(),
      });
      window.localStorage.setItem(
        `bloxbot-project-workflow:v1:${encodeURIComponent(projectKey)}`,
        JSON.stringify({ version: 1, runs }),
      );
      setWorkflowSnapshot({ projectKey, runs, error: null });
    } catch (error) {
      setWorkflowSnapshot({
        ...workflowSnapshot,
        error:
          error instanceof Error
            ? `Couldn't save workflow progress: ${error.message}`
            : "Couldn't save workflow progress.",
      });
    }
  }, [loadedWorkflowProject, projectKey, result, workflowSnapshot]);

  if (!result) return null;
  return {
    ...result,
    verificationSyncError: verificationIsFresh ? null : syncError,
    verificationSyncing: syncing,
    retryVerification,
    workflowRuns: workflowSnapshot.projectKey === projectKey ? workflowSnapshot.runs : [],
    workflowError: workflowSnapshot.projectKey === projectKey ? workflowSnapshot.error : null,
  };
}
