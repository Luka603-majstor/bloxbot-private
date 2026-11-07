import { useQuery, useQueryClient } from "@tanstack/react-query";
import { File, FileImage, FileText, Folder, RefreshCw, Save, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  changedWorkspacePaths,
  decodeWorkspaceText,
  editableWorkspaceFile,
  encodeWorkspaceText,
  isSensitiveWorkspacePath,
  listWorkspaceFiles,
  MAX_WORKSPACE_PREVIEW_BYTES,
  normalizeWorkspacePath,
  previewableWorkspaceImage,
  previewableWorkspaceText,
  type WorkspaceFileEntry,
  workspaceFileCategory,
  workspaceImageDataUrl,
  workspaceTextContainsSensitiveData,
} from "@/lib/opencode/workspaceFiles";
import { useActiveSession } from "@/providers/ActiveSessionProvider";
import { useOpenCodeClient } from "@/providers/OpenCodeClientProvider";

const fileListKey = (sessionId: string) => ["workspace-files", sessionId] as const;
const fileContentKey = (sessionId: string, path: string) =>
  ["workspace-file", sessionId, path] as const;
const sessionChangesKey = (sessionId: string) => ["workspace-session-changes", sessionId] as const;
const INITIAL_FILE_COUNT = 30;
const FILE_FILTERS = [
  { id: "all", label: "All" },
  { id: "session", label: "This chat" },
  { id: "plan", label: "Plans & docs" },
  { id: "image", label: "Images" },
  { id: "code", label: "Code" },
  { id: "other", label: "Other" },
] as const;
type FileFilter = (typeof FILE_FILTERS)[number]["id"];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fileIcon(entry: WorkspaceFileEntry) {
  if (entry.type === "directory") return Folder;
  if (previewableWorkspaceImage(entry.path)) return FileImage;
  if (editableWorkspaceFile(entry.path)) return FileText;
  return File;
}

export default function SessionFilesPanel({ onClose }: { onClose: () => void }) {
  const { activeSessionId } = useActiveSession();
  const { client } = useOpenCodeClient();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [fileFilter, setFileFilter] = useState<FileFilter>("all");
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [originalText, setOriginalText] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const filesQuery = useQuery({
    queryKey: activeSessionId ? fileListKey(activeSessionId) : ["workspace-files", "none"],
    enabled: Boolean(activeSessionId && client),
    staleTime: 30_000,
    queryFn: async () => {
      if (!client) throw new Error("OpenCode is not connected.");
      return listWorkspaceFiles(async (path) => {
        const result = await client.workspaceFiles.list(path, { throwOnError: true });
        if (result.error) throw result.error;
        return result.data;
      });
    },
  });
  const sessionChangesQuery = useQuery({
    queryKey: activeSessionId
      ? sessionChangesKey(activeSessionId)
      : ["workspace-session-changes", "none"],
    enabled: Boolean(activeSessionId && client),
    staleTime: 30_000,
    queryFn: async () => {
      if (!client || !activeSessionId) throw new Error("OpenCode is not connected.");
      const result = await client.session.changedFiles(
        { sessionID: activeSessionId },
        { throwOnError: true },
      );
      if (result.error) throw result.error;
      return changedWorkspacePaths(result.data);
    },
  });

  const selectedFile = filesQuery.data?.files.find(
    (entry) =>
      entry.path === selectedPath && entry.type === "file" && !isSensitiveWorkspacePath(entry.path),
  );
  const fileQuery = useQuery({
    queryKey:
      activeSessionId && selectedPath
        ? fileContentKey(activeSessionId, selectedPath)
        : ["workspace-file", "none"],
    enabled: Boolean(activeSessionId && client && selectedFile),
    staleTime: 30_000,
    queryFn: async () => {
      if (!client || !selectedFile) throw new Error("Select a workspace file first.");
      const path = normalizeWorkspacePath(selectedFile.path);
      if (!path) throw new Error("This file has an invalid workspace path.");
      const result = await client.workspaceFiles.read({ path }, { throwOnError: true });
      if (result.error) throw result.error;
      return result.data;
    },
  });

  useEffect(() => {
    setOriginalText(null);
    setDraft("");
    setReadError(null);
    setSaveError(null);
    setSaved(false);
    if (!selectedFile || !fileQuery.data || !previewableWorkspaceText(selectedFile.path)) return;
    try {
      const text = decodeWorkspaceText(fileQuery.data);
      if (workspaceTextContainsSensitiveData(text)) {
        setReadError("This file wasn’t displayed because its contents may contain sensitive data.");
        return;
      }
      setOriginalText(text);
      setDraft(text);
    } catch (error) {
      setReadError(messageOf(error));
    }
  }, [selectedFile, fileQuery.data]);

  const filteredFiles = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return (filesQuery.data?.files ?? []).filter((entry) => {
      if (isSensitiveWorkspacePath(entry.path)) return false;
      if (query && !entry.path.toLocaleLowerCase().includes(query)) return false;
      if (fileFilter === "session") return sessionChangesQuery.data?.has(entry.path) ?? false;
      return fileFilter === "all" || workspaceFileCategory(entry.path) === fileFilter;
    });
  }, [fileFilter, filesQuery.data?.files, search, sessionChangesQuery.data]);
  const visibleFiles = showAllFiles ? filteredFiles : filteredFiles.slice(0, INITIAL_FILE_COUNT);

  const canEdit = Boolean(
    selectedFile &&
      editableWorkspaceFile(selectedFile.path) &&
      originalText !== null &&
      draft !== originalText,
  );
  const imageType = selectedFile ? previewableWorkspaceImage(selectedFile.path) : null;
  const imageData = useMemo(() => {
    if (!selectedFile || !fileQuery.data || !imageType) return null;
    try {
      return workspaceImageDataUrl(selectedFile.path, fileQuery.data);
    } catch (error) {
      return messageOf(error);
    }
  }, [fileQuery.data, imageType, selectedFile]);

  async function saveFile() {
    if (!client || !activeSessionId || !selectedFile || originalText === null || saving) return;
    if (
      !window.confirm(`Save changes to ${selectedFile.path}? This writes to the session workspace.`)
    ) {
      return;
    }

    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const path = normalizeWorkspacePath(selectedFile.path);
      if (!path || isSensitiveWorkspacePath(path) || !editableWorkspaceFile(path)) {
        throw new Error("This file type cannot be edited in BloxBot.");
      }
      const current = await client.workspaceFiles.read({ path }, { throwOnError: true });
      if (current.error) throw current.error;
      if (decodeWorkspaceText(current.data) !== originalText) {
        throw new Error(
          "This file changed on disk. Reload it before saving to avoid overwriting newer work.",
        );
      }

      const content = encodeWorkspaceText(path, draft);
      const result = await client.workspaceFiles.write({ path, content }, { throwOnError: true });
      if (result.error) throw result.error;
      setOriginalText(draft);
      queryClient.setQueryData(fileContentKey(activeSessionId, path), content);
      await queryClient.invalidateQueries({ queryKey: fileListKey(activeSessionId) });
      setSaved(true);
    } catch (error) {
      setSaveError(messageOf(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside
      className="flex h-full min-h-0 w-full flex-col border-l bg-background"
      aria-label="Session files"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <File aria-hidden="true" size={14} className="text-muted-foreground" />
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium">Session files</h2>
        <button
          type="button"
          onClick={() => void filesQuery.refetch()}
          disabled={filesQuery.isFetching}
          aria-label="Refresh session files"
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw size={13} className={filesQuery.isFetching ? "animate-spin" : ""} />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close session files"
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X size={14} />
        </button>
      </header>

      <div className="shrink-0 border-b px-3 py-2">
        <input
          type="search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setShowAllFiles(false);
          }}
          placeholder="Filter workspace files"
          aria-label="Filter session files"
          className="h-8 w-full rounded-md border bg-transparent px-2 text-xs outline-none focus:border-ring"
        />
        <p className="mt-1 text-[10px] text-muted-foreground">
          Workspace files, filtered by name and type. Common secret files and hidden folders are
          excluded.
        </p>
        <fieldset className="mt-2 flex flex-wrap gap-1">
          <legend className="sr-only">Filter files by type</legend>
          {FILE_FILTERS.map((filter) => (
            <button
              key={filter.id}
              type="button"
              onClick={() => {
                setFileFilter(filter.id);
                setShowAllFiles(false);
              }}
              aria-pressed={fileFilter === filter.id}
              className={`rounded-full border px-2 py-1 text-[10px] transition-colors ${
                fileFilter === filter.id
                  ? "border-foreground/20 bg-accent text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-accent/60"
              }`}
            >
              {filter.label}
            </button>
          ))}
        </fieldset>
        {fileFilter === "session" && sessionChangesQuery.error ? (
          <p role="alert" className="mt-1 text-[10px] text-destructive">
            Couldn’t load this chat’s changed files: {messageOf(sessionChangesQuery.error)}{" "}
            <button
              type="button"
              onClick={() => void sessionChangesQuery.refetch()}
              className="underline"
            >
              Retry
            </button>
          </p>
        ) : null}
      </div>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(96px,35%)_minmax(0,1fr)]">
        <ul className="min-h-0 overflow-y-auto border-b p-1" aria-label="Workspace files">
          {filesQuery.isLoading ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">Loading workspace files…</p>
          ) : filesQuery.error ? (
            <div className="px-2 py-3 text-xs text-destructive" role="alert">
              Couldn’t load files: {messageOf(filesQuery.error)}
              <button
                type="button"
                onClick={() => void filesQuery.refetch()}
                className="ml-1 underline"
              >
                Retry
              </button>
            </div>
          ) : visibleFiles.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              {search || fileFilter !== "all"
                ? "No matching files."
                : "No files found in this workspace."}
            </p>
          ) : (
            <>
              {visibleFiles.map((entry) => {
                const Icon = fileIcon(entry);
                const inSession = sessionChangesQuery.data?.has(entry.path) ?? false;
                return (
                  <li key={entry.path} className="list-none">
                    <button
                      type="button"
                      onClick={() =>
                        entry.type === "file" ? setSelectedPath(entry.path) : setSearch(entry.path)
                      }
                      title={entry.path}
                      className={`flex w-full min-w-0 items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] ${
                        selectedPath === entry.path
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                      }`}
                    >
                      <Icon aria-hidden="true" size={12} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{entry.path}</span>
                      {inSession ? (
                        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[9px] text-primary">
                          this chat
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
              {filteredFiles.length > INITIAL_FILE_COUNT ? (
                <li className="list-none px-1 py-2 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllFiles((expanded) => !expanded)}
                    className="rounded px-3 py-1 text-[10px] font-medium text-primary hover:bg-accent"
                  >
                    {showAllFiles
                      ? "Show less"
                      : `Show more (${filteredFiles.length - INITIAL_FILE_COUNT} remaining)`}
                  </button>
                </li>
              ) : null}
            </>
          )}
          {filesQuery.data?.truncated ? (
            <p className="px-2 py-2 text-[10px] text-amber-700 dark:text-amber-300">
              File list capped for performance. Filter by folder or name to narrow results.
            </p>
          ) : null}
        </ul>

        <section className="flex min-h-0 flex-col">
          {selectedFile ? (
            <>
              <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[10px]"
                  title={selectedFile.path}
                >
                  {selectedFile.path}
                </span>
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => void saveFile()}
                    disabled={saving}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-foreground px-2 py-1 text-[10px] text-background disabled:opacity-50"
                  >
                    <Save size={11} />
                    {saving ? "Saving…" : "Save"}
                  </button>
                ) : null}
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-2">
                {fileQuery.isLoading ? (
                  <p className="text-xs text-muted-foreground">Loading file…</p>
                ) : fileQuery.error ? (
                  <p role="alert" className="text-xs text-destructive">
                    Couldn’t read this file: {messageOf(fileQuery.error)}
                  </p>
                ) : readError ? (
                  <p role="alert" className="text-xs text-muted-foreground">
                    {readError}
                  </p>
                ) : imageType ? (
                  typeof imageData === "string" && imageData.startsWith("data:") ? (
                    <img
                      src={imageData}
                      alt={selectedFile.path}
                      className="mx-auto max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <p className="text-xs text-muted-foreground">{imageData}</p>
                  )
                ) : originalText !== null ? (
                  <textarea
                    aria-label={`Edit ${selectedFile.path}`}
                    value={draft}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      setSaved(false);
                      setSaveError(null);
                    }}
                    readOnly={!editableWorkspaceFile(selectedFile.path)}
                    spellCheck={selectedFile.path.toLowerCase().endsWith(".md")}
                    className="h-full min-h-24 w-full resize-none rounded-md border bg-muted/20 p-2 font-mono text-[11px] leading-5 outline-none focus:border-ring read-only:cursor-default"
                  />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Preview is available for common raster images and UTF-8 text. This file type is
                    listed but not rendered here.
                  </p>
                )}
              </div>
              {fileQuery.data && fileQuery.data.byteLength > MAX_WORKSPACE_PREVIEW_BYTES ? (
                <p className="border-t px-3 py-1 text-[10px] text-muted-foreground">
                  File exceeds the 8 MB preview limit.
                </p>
              ) : null}
              {saveError || saved ? (
                <p
                  role={saveError ? "alert" : "status"}
                  className={`shrink-0 border-t px-3 py-1.5 text-[10px] ${
                    saveError ? "text-destructive" : "text-emerald-700 dark:text-emerald-300"
                  }`}
                >
                  {saveError ?? "Saved."}
                </p>
              ) : null}
            </>
          ) : (
            <p className="m-auto px-4 text-center text-xs text-muted-foreground">
              Select a file to preview it. Only Markdown, text, JSON, YAML, and TOML files can be
              edited.
            </p>
          )}
        </section>
      </div>
    </aside>
  );
}
