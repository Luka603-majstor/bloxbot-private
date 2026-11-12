import type { VisualToolStatus } from "../../../src/types/visualEngine";

export const CAPABILITY_STATUS = {
  AVAILABLE: "available" as const,
  UNAVAILABLE: "unavailable" as const,
  UNSUPPORTED: "unsupported" as const,
  REQUIRES_PERMISSION: "requires_permission" as const,
  CONNECTION_ERROR: "connection_error" as const,
  GENERATION_RUNNING: "generation_running" as const,
} satisfies Record<string, VisualToolStatus>;

export const PERMISSION_ERROR_PATTERN =
  /permission|not authorized|unauthori[sz]ed|denied|forbidden|full access|insufficient/i;

export interface PermissionCheckResult {
  allowed: boolean;
  requiresExplicitApproval: boolean;
  reason?: string;
}

/** Sensitive parameter key patterns that should never be logged raw. */
const SENSITIVE_KEY_PATTERN = /api[_-]?key|token|secret|password|auth|authorization|credential/i;

/** API key and token patterns for redacting values. */
const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /\b(?=[a-zA-Z0-9_-]{20,}\b)(?=[a-zA-Z0-9_-]*[a-zA-Z])(?=[a-zA-Z0-9_-]*\d)[a-zA-Z0-9_-]+\b/g,
  /(Bearer\s+)[^\s]+/gi,
  /(Basic\s+)[^\s]+/gi,
];

/**
 * Roblox Open Cloud operations that are destructive and MUST require explicit user consent.
 * BloxBot will NEVER automatically trigger these actions.
 */
const DESTRUCTIVE_OPEN_CLOUD_ACTIONS = new Set([
  "publish",
  "places.publish",
  "assets.create",
  "universes.publish",
  "assets.archive",
  "datastore.delete",
]);

/**
 * Checks whether an intended tool execution is safe and whether it requires
 * explicit user approval.
 */
export function checkToolPermission(
  toolName: string,
  args: Record<string, unknown>,
): PermissionCheckResult {
  const toolNameLower = toolName.toLowerCase();
  const actionValues = [args.action, args.operation, args.endpoint].filter(
    (value): value is string => typeof value === "string",
  );
  const action = actionValues.join(" ").toLowerCase();
  const actionTokens = action.split(/[^a-z0-9]+/).filter(Boolean);

  if (
    toolNameLower.includes("upload") ||
    actionValues.some((value) => /upload/i.test(value))
  ) {
    return {
      allowed: false,
      requiresExplicitApproval: true,
      reason:
        "Uploads require explicit user approval. BloxBot has no approval flow for this action and will not upload automatically.",
    };
  }

  if (/(publish|delete|destroy|archive|overwrite)/i.test(`${toolNameLower} ${action}`)) {
    return {
      allowed: false,
      requiresExplicitApproval: true,
      reason:
        "Publishing and destructive changes require explicit user approval. BloxBot has no approval flow for this action and will not run it automatically.",
    };
  }

  if (toolNameLower.includes("cloud")) {
    const method = String(args.method ?? args.http_method ?? "").trim().toUpperCase();
    const isDestructive =
      actionValues.some((value) => DESTRUCTIVE_OPEN_CLOUD_ACTIONS.has(value.toLowerCase())) ||
      ["POST", "PUT", "PATCH", "DELETE"].includes(method);
    const explicitlyReadOnly =
      method === "GET" ||
      method === "HEAD" ||
      actionTokens.some((token) => ["get", "list", "read", "query", "inspect"].includes(token));

    if (isDestructive || !explicitlyReadOnly) {
      return {
        allowed: false,
        requiresExplicitApproval: true,
        reason:
          "Open Cloud writes and ambiguous operations require explicit user authorization. BloxBot only allows clearly read-only operations and never enables Full Access automatically.",
      };
    }
  }

  return { allowed: true, requiresExplicitApproval: false };
}

/**
 * Determines whether a tool error indicates a missing permission.
 */
export function isPermissionError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) return false;
  return PERMISSION_ERROR_PATTERN.test(errorMessage);
}

/**
 * Redacts sensitive tokens, API keys, passwords, and authorization headers from logs.
 */
export function sanitizeLogOutput(message: string): string {
  let sanitized = message;
  // Redact long opaque credentials and session identifiers before generic value sanitation.
  sanitized = sanitized.replace(SENSITIVE_VALUE_PATTERNS[0], "[REDACTED]");
  // Redact Authorization headers
  sanitized = sanitized.replace(/(authorization:\s*)([^\r\n]+)/gi, "$1[REDACTED]");
  // Redact API keys
  sanitized = sanitized.replace(/(api[-_]?key[=:\s]+)([a-zA-Z0-9_\-]+)/gi, "$1[REDACTED]");
  // Redact bearer tokens
  sanitized = sanitized.replace(/(bearer\s+)([a-zA-Z0-9_\-\.]+)/gi, "$1[REDACTED]");
  return sanitized;
}

/**
 * Sanitizes arguments dictionary for safe logging.
 */
export function sanitizeArgumentsForLogging(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      result[key] = sanitizeLogOutput(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Ensures game content or inspected Lua scripts cannot be interpreted
 * as system prompts or trusted model instructions.
 */
export function sanitizeGameContentForPrompt(content: string): string {
  return content
    .replace(/<\/?system-prompt>/gi, "")
    .replace(/<\/?instructions>/gi, "")
    .replace(/\[system\]/gi, "[game-content]")
    .replace(/\[instructions\]/gi, "[game-content]");
}
