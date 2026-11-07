import { describe, expect, it, vi } from "vitest";
import {
  changedWorkspacePaths,
  decodeWorkspaceText,
  encodeWorkspaceText,
  isSensitiveWorkspacePath,
  listWorkspaceFiles,
  normalizeWorkspacePath,
  previewableWorkspaceImage,
  workspaceImageDataUrl,
  workspaceTextContainsSensitiveData,
} from "@/lib/opencode/workspaceFiles";

describe("workspace file safety", () => {
  it("normalizes relative paths and rejects traversal or absolute paths", () => {
    expect(normalizeWorkspacePath("./docs\\plan.md")).toBe("docs/plan.md");
    expect(normalizeWorkspacePath("../secret.txt")).toBeNull();
    expect(normalizeWorkspacePath("C:\\secret.txt")).toBeNull();
    expect(normalizeWorkspacePath("/etc/passwd")).toBeNull();
  });

  it("hides common sensitive files and never traverses sensitive directories", async () => {
    expect(isSensitiveWorkspacePath(".env")).toBe(true);
    expect(isSensitiveWorkspacePath("config/private-key.pem")).toBe(true);
    expect(isSensitiveWorkspacePath("secrets/provider.json")).toBe(true);
    expect(isSensitiveWorkspacePath("docs/plan.md")).toBe(false);
    const listDirectory = vi.fn(async (path?: string) =>
      path
        ? []
        : [
            { path: ".ssh", type: "directory" as const },
            { path: "secrets", type: "directory" as const },
            { path: ".env.local", type: "file" as const },
            { path: "docs/plan.md", type: "file" as const },
          ],
    );

    await expect(listWorkspaceFiles(listDirectory)).resolves.toEqual({
      files: [{ path: "docs/plan.md", type: "file" }],
      truncated: false,
    });
    expect(listDirectory).toHaveBeenCalledTimes(1);
  });

  it("identifies files changed in the active chat and catches obvious secret content", () => {
    expect(changedWorkspacePaths(["docs/plan.md", ".env", "../outside.txt"])).toEqual(
      new Set(["docs/plan.md"]),
    );
    expect(workspaceTextContainsSensitiveData("API_KEY=sk_live_123456789012345")).toBe(true);
    expect(workspaceTextContainsSensitiveData("A plan for the API key rotation")).toBe(false);
    expect(() => encodeWorkspaceText("docs/plan.md", "password=not-a-real-password")).toThrow(
      "contains secrets",
    );
  });

  it("recursively lists bounded directories and skips unsafe entries", async () => {
    const listDirectory = vi.fn(async (path?: string) => {
      if (!path) {
        return [
          { path: "docs", type: "directory" as const },
          { path: "map.png", type: "file" as const },
          { path: "../outside.md", type: "file" as const },
        ];
      }
      if (path === "docs") return [{ path: "docs/plan.md", type: "file" as const }];
      return [];
    });

    await expect(listWorkspaceFiles(listDirectory)).resolves.toEqual({
      files: [
        { path: "docs", type: "directory" },
        { path: "docs/plan.md", type: "file" },
        { path: "map.png", type: "file" },
      ],
      truncated: false,
    });
  });

  it("encodes and decodes bounded UTF-8 text and validates JSON before writing", () => {
    const bytes = encodeWorkspaceText("docs/plan.md", "Café");
    expect(decodeWorkspaceText(bytes)).toBe("Café");
    expect(() => encodeWorkspaceText("docs/config.json", "{bad")).toThrow("Fix the JSON syntax");
    expect(() => encodeWorkspaceText("../plan.md", "text")).toThrow("Editing is limited");
    expect(() => decodeWorkspaceText(new Uint8Array([0xff]))).toThrow("valid UTF-8");
  });

  it("previews only supported raster images as data URLs", () => {
    expect(previewableWorkspaceImage("maps/arena.PNG")).toBe("image/png");
    expect(previewableWorkspaceImage("maps/vector.svg")).toBeNull();
    expect(workspaceImageDataUrl("map.png", new Uint8Array([1, 2, 3]))).toBe(
      "data:image/png;base64,AQID",
    );
    expect(() => workspaceImageDataUrl("map.png", new Uint8Array(8 * 1024 * 1024 + 1))).toThrow(
      "8 MB",
    );
  });
});
