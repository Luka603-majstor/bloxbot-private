import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export const RECORD_BUILD_PLAN_TOOL_NAME = "bloxbot_record_build_plan";
export const UPDATE_BUILD_TASK_TOOL_NAME = "bloxbot_update_build_task";
export const PREVIEW_SCRIPT_CHANGE_TOOL_NAME = "bloxbot_preview_script_change";
export const RUN_BUILD_CHECK_TOOL_NAME = "bloxbot_run_build_check";

export interface BuildTask {
  id: string;
  title: string;
  status: "pending" | "in_progress" | "completed";
}

export interface BuildCheckResult {
  checkId: string;
  toolName: string;
  status: "pass" | "fail" | "not_testable";
  evidence: string;
  recordedAt: number;
}

export interface BuildPlan {
  studioId: string;
  projectKey: string;
  tasks: BuildTask[];
  requiredChecks: string[];
  checkResults: BuildCheckResult[];
  updatedAt: number;
}

export interface PendingScriptReview {
  id: string;
  studioId: string;
  path: string;
  action: "created" | "modified";
  summary: string;
  diff: string;
  before: string;
  after: string;
  createdAt: number;
}

export const recordBuildPlanTool: Tool = {
  name: RECORD_BUILD_PLAN_TOOL_NAME,
  description:
    "Record or refresh the ordered production plan for this Studio project before changing it. Keep tasks small and ordered; list concrete acceptance checks. This is required before script writes.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["studio_id", "project_key", "tasks", "required_checks"],
    properties: {
      studio_id: { type: "string", minLength: 1, maxLength: 512 },
      project_key: { type: "string", minLength: 1, maxLength: 256 },
      tasks: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "title"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 128 },
            title: { type: "string", minLength: 1, maxLength: 500 },
          },
        },
      },
      required_checks: {
        type: "array",
        minItems: 1,
        maxItems: 40,
        items: { type: "string", minLength: 1, maxLength: 256 },
      },
    },
  },
};

export const updateBuildTaskTool: Tool = {
  name: UPDATE_BUILD_TASK_TOOL_NAME,
  description:
    "Update a recorded task as work progresses. Complete tasks in plan order. The final task stays open until every required check has a recorded Pass result from bloxbot_run_build_check.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["studio_id", "task_id", "status"],
    properties: {
      studio_id: { type: "string", minLength: 1, maxLength: 512 },
      task_id: { type: "string", minLength: 1, maxLength: 128 },
      status: { type: "string", enum: ["pending", "in_progress", "completed"] },
    },
  },
};

export const runBuildCheckTool: Tool = {
  name: RUN_BUILD_CHECK_TOOL_NAME,
  description:
    "Run one required build check through a supported read-only or diagnostic tool, record its actual structured result, and return Pass, Fail, or Not testable. Tool-call success alone is never a Pass. Unsupported checks and outputs without an explicit result are recorded as Not testable.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["studio_id", "check_id", "tool_name", "tool_arguments"],
    properties: {
      studio_id: { type: "string", minLength: 1, maxLength: 512 },
      check_id: { type: "string", minLength: 1, maxLength: 256 },
      tool_name: { type: "string", minLength: 1, maxLength: 256 },
      tool_arguments: { type: "object", additionalProperties: true },
    },
  },
};

function resultText(result: CallToolResult): string {
  return (result.content ?? [])
    .map((item) => (item.type === "text" ? item.text : ""))
    .filter(Boolean)
    .join("\n")
    .slice(0, 4_000);
}

export function classifyBuildCheckResult(
  toolName: string,
  result: CallToolResult,
): BuildCheckResult["status"] {
  if (result.isError === true) return "fail";
  const text = resultText(result);
  if (!text) return "not_testable";
  if (toolName === "bloxbot_check_luau") {
    try {
      const output: unknown = JSON.parse(text);
      if (output && typeof output === "object" && "status" in output) {
        const report = output as { status?: unknown; robloxTypesConfigured?: unknown };
        if (report.status === "no_diagnostics" && report.robloxTypesConfigured === true) {
          return "pass";
        }
        if (report.status === "diagnostics" || report.status === "failed") return "fail";
      }
    } catch {
      return "not_testable";
    }
    return "not_testable";
  }
  return "not_testable";
}

export const previewScriptChangeTool: Tool = {
  name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
  description:
    "Stage a full replacement for an existing Roblox script, or create a new Script, LocalScript, or ModuleScript by supplying script_class. BloxBot presents the full diff for explicit user approval, verifies the live target has not changed, then applies and verifies the source. Use this instead of multi_edit or execute_luau in Edit mode. Requires a recorded build plan.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["studio_id", "script_path", "new_source"],
    properties: {
      studio_id: { type: "string", minLength: 1, maxLength: 512 },
      script_path: { type: "string", minLength: 1, maxLength: 2048 },
      new_source: { type: "string", maxLength: 250000 },
      script_class: { type: "string", enum: ["Script", "LocalScript", "ModuleScript"] },
      summary: { type: "string", maxLength: 500 },
    },
  },
};

export function sourceDiff(before: string, after: string): string {
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]
  ) {
    suffix += 1;
  }
  const removed = oldLines.slice(prefix, oldLines.length - suffix);
  const added = newLines.slice(prefix, newLines.length - suffix);
  const unchangedBefore = oldLines.slice(Math.max(0, prefix - 3), prefix);
  const unchangedAfter = suffix
    ? oldLines.slice(oldLines.length - suffix, oldLines.length - suffix + 3)
    : [];
  const oldStart = Math.max(1, prefix - unchangedBefore.length + 1);
  const newStart = Math.max(1, prefix - unchangedBefore.length + 1);
  const lines = [
    `@@ -${oldStart},${unchangedBefore.length + removed.length + unchangedAfter.length} +${newStart},${unchangedBefore.length + added.length + unchangedAfter.length} @@`,
    ...unchangedBefore.map((line) => ` ${line}`),
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    ...unchangedAfter.map((line) => ` ${line}`),
  ];
  return lines.join("\n");
}

export function validateBuildPlanInput(input: Record<string, unknown>): {
  studioId: string;
  projectKey: string;
  tasks: BuildTask[];
  requiredChecks: string[];
} {
  if (
    typeof input.studio_id !== "string" ||
    !input.studio_id.trim() ||
    input.studio_id.length > 512 ||
    typeof input.project_key !== "string" ||
    !input.project_key.trim() ||
    input.project_key.length > 256 ||
    !Array.isArray(input.tasks) ||
    input.tasks.length === 0 ||
    input.tasks.length > 100 ||
    !Array.isArray(input.required_checks) ||
    input.required_checks.length === 0 ||
    input.required_checks.length > 40 ||
    input.required_checks.some(
      (check) => typeof check !== "string" || !check.trim() || check.length > 256,
    )
  ) {
    throw new TypeError("Build plan contains invalid or unsupported values.");
  }
  const seen = new Set<string>();
  const tasks = input.tasks.map((task, index): BuildTask => {
    if (
      task === null ||
      typeof task !== "object" ||
      Array.isArray(task) ||
      typeof task.id !== "string" ||
      !task.id.trim() ||
      task.id.length > 128 ||
      typeof task.title !== "string" ||
      !task.title.trim() ||
      task.title.length > 500 ||
      seen.has(task.id)
    ) {
      throw new TypeError(`Build task ${index + 1} contains invalid values or a duplicate ID.`);
    }
    seen.add(task.id);
    return { id: task.id, title: task.title, status: "pending" };
  });
  return {
    studioId: input.studio_id,
    projectKey: input.project_key,
    tasks,
    requiredChecks: [...new Set(input.required_checks as string[])],
  };
}
