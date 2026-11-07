export interface WorkspaceFileEntry {
  path: string;
  type: "file" | "directory";
}

export const MAX_WORKSPACE_FILE_COUNT = 2_000;
export const MAX_WORKSPACE_DIRECTORY_COUNT = 300;
export const MAX_WORKSPACE_TEXT_BYTES = 512 * 1024;
export const MAX_WORKSPACE_PREVIEW_BYTES = 8 * 1024 * 1024;

export type WorkspaceFileCategory = "plan" | "image" | "code" | "other";

const EDITABLE_EXTENSIONS = new Set(["md", "txt", "json", "yaml", "yml", "toml"]);
const TEXT_PREVIEW_EXTENSIONS = new Set([
  ...EDITABLE_EXTENSIONS,
  "csv",
  "log",
  "xml",
  "ini",
  "cfg",
  "lua",
  "luau",
]);
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};
const SENSITIVE_DIRECTORIES = new Set([
  ".aws",
  ".azure",
  ".config",
  ".docker",
  ".git",
  ".gcloud",
  ".kube",
  ".npm",
  ".ssh",
  "certificates",
  "certs",
  "credentials",
  "keys",
  "private",
  "secrets",
  "vault",
]);
const SENSITIVE_FILE_EXTENSIONS = new Set([
  "asc",
  "cer",
  "crt",
  "db",
  "der",
  "env",
  "gpg",
  "jks",
  "kdbx",
  "keystore",
  "key",
  "p12",
  "p8",
  "p7b",
  "p7c",
  "pem",
  "pfx",
  "sqlite",
  "sqlite3",
]);
const SENSITIVE_NAME =
  /(?:^|[._-])(?:access[-_]?key|api[-_]?key|auth|client[-_]?secret|credential|credentials|password|passwd|private[-_]?key|secret|secrets|token)(?:$|[._-])/i;
const SENSITIVE_ASSIGNMENT =
  /^\s*(?:export\s+)?["']?(?:api[_-]?key|access[_-]?key|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|secret|token)["']?\s*[:=]\s*["']?(?!\$\{|<|your\b|example\b|placeholder\b|changeme\b|xxx\b)[A-Za-z0-9_./+=-]{12,}["']?\s*(?:#.*)?$/im;
const SENSITIVE_CONTENT_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}={0,2}/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /["'](?:access[_-]?key|api[_-]?key|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|secret|token)["']\s*:\s*["'](?!\$\{|<|your\b|example\b|placeholder\b|changeme\b|xxx\b)[A-Za-z0-9_./+=-]{12,}["']/im,
  SENSITIVE_ASSIGNMENT,
];

export function normalizeWorkspacePath(path: string): string | null {
  if (!path || path.length > 2048 || path.includes("\0")) return null;
  const normalized = path.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.split("/").some((segment) => segment === "..")
  ) {
    return null;
  }
  const segments = normalized.split("/").filter((segment) => segment && segment !== ".");
  return segments.length > 0 ? segments.join("/") : null;
}

export function isSensitiveWorkspacePath(path: string): boolean {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return true;
  const segments = normalized.split("/");
  const basename = segments[segments.length - 1]?.toLowerCase() ?? "";
  const extension = basename.split(".").pop() ?? "";
  return (
    segments.some((segment) => {
      const lower = segment.toLowerCase();
      return (
        lower.startsWith(".") ||
        SENSITIVE_DIRECTORIES.has(lower) ||
        SENSITIVE_NAME.test(lower) ||
        lower === "id_rsa" ||
        lower === "id_ed25519" ||
        lower === "known_hosts" ||
        lower === "netrc" ||
        lower === ".npmrc" ||
        lower === ".pypirc"
      );
    }) ||
    basename === "netrc" ||
    basename === "known_hosts" ||
    basename === "id_rsa" ||
    basename === "id_ed25519" ||
    basename === ".npmrc" ||
    basename === ".pypirc" ||
    basename === ".env" ||
    basename.startsWith(".env.") ||
    SENSITIVE_FILE_EXTENSIONS.has(extension)
  );
}

export function editableWorkspaceFile(path: string): boolean {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized || isSensitiveWorkspacePath(normalized)) return false;
  const extension = normalized.split(".").pop()?.toLowerCase();
  return extension !== undefined && EDITABLE_EXTENSIONS.has(extension);
}

export function previewableWorkspaceText(path: string): boolean {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized || isSensitiveWorkspacePath(normalized)) return false;
  const extension = normalized.split(".").pop()?.toLowerCase();
  return extension !== undefined && TEXT_PREVIEW_EXTENSIONS.has(extension);
}

export function previewableWorkspaceImage(path: string): string | null {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized || isSensitiveWorkspacePath(normalized)) return null;
  const extension = normalized.split(".").pop()?.toLowerCase();
  return extension ? (IMAGE_TYPES[extension] ?? null) : null;
}

export function workspaceFileCategory(path: string): WorkspaceFileCategory {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return "other";
  if (previewableWorkspaceImage(normalized)) return "image";
  const lower = normalized.toLowerCase();
  const extension = lower.split(".").pop() ?? "";
  if (
    ["md", "mdx", "txt", "rst", "adoc", "pdf"].includes(extension) ||
    /\b(plan|blueprint|readme|notes|design|map)\b/.test(lower)
  ) {
    return "plan";
  }
  if (
    [
      "c",
      "cpp",
      "cs",
      "css",
      "go",
      "html",
      "java",
      "js",
      "jsx",
      "lua",
      "luau",
      "py",
      "rs",
      "sh",
      "sql",
      "ts",
      "tsx",
    ].includes(extension)
  ) {
    return "code";
  }
  return "other";
}

export function workspaceTextContainsSensitiveData(text: string): boolean {
  return SENSITIVE_CONTENT_PATTERNS.some((pattern) => pattern.test(text));
}

export function changedWorkspacePaths(files: readonly string[]): Set<string> {
  const paths = new Set<string>();
  for (const file of files) {
    const path = normalizeWorkspacePath(file);
    if (path && !isSensitiveWorkspacePath(path)) paths.add(path);
  }
  return paths;
}

export async function listWorkspaceFiles(
  listDirectory: (path?: string) => Promise<readonly WorkspaceFileEntry[]>,
): Promise<{ files: WorkspaceFileEntry[]; truncated: boolean }> {
  const sortFiles = (files: WorkspaceFileEntry[]) =>
    files.sort((left, right) =>
      left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: "base" }),
    );
  const directories = [""];
  const visitedDirectories = new Set<string>();
  const entries = new Map<string, WorkspaceFileEntry>();

  while (directories.length > 0 && visitedDirectories.size < MAX_WORKSPACE_DIRECTORY_COUNT) {
    const batch = directories.splice(0, 8).filter((path) => !visitedDirectories.has(path));
    if (batch.length === 0) continue;
    for (const path of batch) visitedDirectories.add(path);

    const results = await Promise.all(batch.map((path) => listDirectory(path || undefined)));
    for (const result of results) {
      for (const entry of result) {
        const path = normalizeWorkspacePath(entry.path);
        if (
          !path ||
          isSensitiveWorkspacePath(path) ||
          (entry.type !== "file" && entry.type !== "directory")
        ) {
          continue;
        }
        if (!entries.has(path) && entries.size >= MAX_WORKSPACE_FILE_COUNT) {
          return {
            files: sortFiles([...entries.values()]),
            truncated: true,
          };
        }
        entries.set(path, { path, type: entry.type });
        if (entry.type === "directory" && !visitedDirectories.has(path)) {
          directories.push(path);
        }
      }
    }
  }

  return {
    files: sortFiles([...entries.values()]),
    truncated: directories.length > 0 || visitedDirectories.size >= MAX_WORKSPACE_DIRECTORY_COUNT,
  };
}

export function decodeWorkspaceText(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_WORKSPACE_TEXT_BYTES) {
    throw new Error("This file is too large to edit in BloxBot (limit: 512 KB).");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("This file is not valid UTF-8 text and cannot be edited here.");
  }
}

export function encodeWorkspaceText(path: string, value: string): Uint8Array {
  if (!editableWorkspaceFile(path)) {
    throw new Error("Editing is limited to Markdown, text, JSON, YAML, and TOML files.");
  }
  if (new TextEncoder().encode(value).byteLength > MAX_WORKSPACE_TEXT_BYTES) {
    throw new Error("This file is too large to save from BloxBot (limit: 512 KB).");
  }
  if (workspaceTextContainsSensitiveData(value)) {
    throw new Error(
      "This content looks like it contains secrets and cannot be saved from BloxBot.",
    );
  }
  if (path.toLowerCase().endsWith(".json")) {
    try {
      JSON.parse(value);
    } catch {
      throw new Error("Fix the JSON syntax before saving.");
    }
  }
  return new TextEncoder().encode(value);
}

export function workspaceImageDataUrl(path: string, bytes: Uint8Array): string {
  const mimeType = previewableWorkspaceImage(path);
  if (!mimeType) throw new Error("This image format cannot be previewed safely.");
  if (bytes.byteLength > MAX_WORKSPACE_PREVIEW_BYTES) {
    throw new Error("This image is too large to preview in BloxBot (limit: 8 MB).");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}
