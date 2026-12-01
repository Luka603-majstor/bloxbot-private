import { Tabs as TabsPrimitive } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import {
  type ProjectMemorySection,
  type ProjectMemory as ProjectMemoryState,
  useProjectMemory,
} from "@/hooks/useProjectMemory";

type MemorySection =
  | "style"
  | "conventions"
  | "architecture"
  | "decisions"
  | "constraints"
  | "antiPatterns";
type TextMemorySection = Exclude<MemorySection, "antiPatterns">;

const SECTION_COPY: Record<MemorySection, { title: string; description: string }> = {
  style: {
    title: "Game Style Guide",
    description: "Persistent world, visual, thematic, and gameplay direction for this place.",
  },
  conventions: {
    title: "Coding Conventions",
    description: "Preferred Luau patterns, naming, and where scripts or instances belong.",
  },
  architecture: {
    title: "Architecture Map",
    description:
      "Confirmed systems, ownership, important scripts/modules, remotes, and their paths.",
  },
  decisions: {
    title: "Design Decisions",
    description: "Project decisions and the rationale that should persist between chats.",
  },
  constraints: {
    title: "Known Constraints",
    description:
      "Known technical, gameplay, performance, compatibility, or production constraints.",
  },
  antiPatterns: {
    title: "Anti-Patterns / Don't Do This",
    description: "Patterns, actions, or references the AI should avoid in this project.",
  },
};

function isMemorySection(value: string): value is MemorySection {
  return (
    value === "style" ||
    value === "conventions" ||
    value === "architecture" ||
    value === "decisions" ||
    value === "constraints" ||
    value === "antiPatterns"
  );
}

function sameMemory(left: ProjectMemoryState, right: ProjectMemoryState): boolean {
  return (
    left.gameStyleGuide === right.gameStyleGuide &&
    left.codingConventions === right.codingConventions &&
    left.architectureMap === right.architectureMap &&
    left.designDecisions === right.designDecisions &&
    left.knownConstraints === right.knownConstraints &&
    left.antiPatterns.length === right.antiPatterns.length &&
    left.antiPatterns.every((item, index) => item === right.antiPatterns[index]) &&
    (Object.keys(left.freshness) as ProjectMemorySection[]).every(
      (key) =>
        left.freshness[key].source === right.freshness[key].source &&
        left.freshness[key].verifiedAt === right.freshness[key].verifiedAt,
    )
  );
}

const TEXT_FIELD_FOR_SECTION: Record<
  TextMemorySection,
  | "gameStyleGuide"
  | "codingConventions"
  | "architectureMap"
  | "designDecisions"
  | "knownConstraints"
> = {
  style: "gameStyleGuide",
  conventions: "codingConventions",
  architecture: "architectureMap",
  decisions: "designDecisions",
  constraints: "knownConstraints",
};

const FRESHNESS_FIELD_FOR_SECTION: Record<MemorySection, ProjectMemorySection> = {
  style: "gameStyleGuide",
  conventions: "codingConventions",
  architecture: "architectureMap",
  decisions: "designDecisions",
  constraints: "knownConstraints",
  antiPatterns: "antiPatterns",
};

export default function ProjectMemory() {
  const { projectName, projectId, projectKey, hasProject, memory, error, save } =
    useProjectMemory();
  const [draft, setDraft] = useState<{ projectKey: string | null; memory: ProjectMemoryState }>(
    () => ({ projectKey, memory }),
  );
  const [activeSection, setActiveSection] = useState<MemorySection>("style");
  const [newAntiPattern, setNewAntiPattern] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const projectKeyRef = useRef(projectKey);

  useEffect(() => {
    setDraft({ projectKey, memory });
    setSaveError(null);
  }, [projectKey, memory]);

  useEffect(() => {
    if (projectKeyRef.current === projectKey) return;
    projectKeyRef.current = projectKey;
    setSaved(false);
    setNewAntiPattern("");
  }, [projectKey]);

  const currentDraft = draft.projectKey === projectKey ? draft.memory : memory;
  const isDirty = !sameMemory(currentDraft, memory);
  const section = SECTION_COPY[activeSection];
  const textField = activeSection === "antiPatterns" ? null : TEXT_FIELD_FOR_SECTION[activeSection];
  const freshnessField = FRESHNESS_FIELD_FOR_SECTION[activeSection];
  const freshness = currentDraft.freshness[freshnessField];
  const textAreaClass =
    "mt-2 min-h-36 w-full resize-y rounded-md border bg-background px-3 py-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none";

  function updateDraft(update: (current: ProjectMemoryState) => ProjectMemoryState) {
    setDraft({ projectKey, memory: update(currentDraft) });
    setSaved(false);
    setSaveError(null);
  }

  function handleSave() {
    try {
      save(currentDraft);
      setSaveError(null);
      setSaved(true);
    } catch (saveFailure) {
      setSaved(false);
      setSaveError(
        saveFailure instanceof Error ? saveFailure.message : "Couldn't save project memory.",
      );
    }
  }

  function markSectionVerified() {
    const updatedMemory: ProjectMemoryState = {
      ...currentDraft,
      freshness: {
        ...currentDraft.freshness,
        [freshnessField]: { ...freshness, verifiedAt: Date.now() },
      },
    };
    try {
      save(updatedMemory);
      setDraft({ projectKey, memory: updatedMemory });
      setSaveError(null);
      setSaved(true);
    } catch (saveFailure) {
      setSaved(false);
      setSaveError(
        saveFailure instanceof Error ? saveFailure.message : "Couldn't save project memory.",
      );
    }
  }

  function addAntiPattern() {
    const item = newAntiPattern.trim();
    if (!item) return;
    if (currentDraft.antiPatterns.length >= 30) {
      setSaveError("Add no more than 30 anti-patterns.");
      return;
    }
    if (item.length > 500) {
      setSaveError("Each anti-pattern must be 500 characters or fewer.");
      return;
    }
    updateDraft((current) => ({ ...current, antiPatterns: [...current.antiPatterns, item] }));
    setNewAntiPattern("");
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-6">
      <header className="mb-5">
        <h2 className="text-base font-semibold">Project Memory</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          Keep project-specific guidance across chats. It is included with each AI request for the
          selected Studio place.
        </p>
        <div className="mt-3 rounded-lg border bg-card px-3 py-2.5">
          <div className="text-xs text-muted-foreground">Current project</div>
          <div className="mt-0.5 truncate text-sm font-medium">
            {projectName ?? "No Studio project selected"}
          </div>
          {projectId ? (
            <div className="mt-0.5 text-xs text-muted-foreground">Place ID: {projectId}</div>
          ) : null}
        </div>
      </header>

      {!hasProject ? (
        <p className="mb-4 rounded-md border border-dashed px-3 py-2.5 text-sm text-muted-foreground">
          Select an open Roblox Studio place in the chat to create or edit its project memory.
          Memories are kept separate for each place.
        </p>
      ) : null}

      {error && !saveError ? (
        <p
          role="alert"
          className="mb-3 rounded-md border border-destructive/30 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}

      <TabsPrimitive.Root
        value={activeSection}
        onValueChange={(value) => {
          if (isMemorySection(value)) setActiveSection(value);
        }}
      >
        <TabsPrimitive.List
          aria-label="Project memory sections"
          className="mb-3 flex flex-wrap gap-1 rounded-lg border bg-muted/50 p-1"
        >
          {(Object.keys(SECTION_COPY) as MemorySection[]).map((sectionKey) => (
            <TabsPrimitive.Trigger
              key={sectionKey}
              value={sectionKey}
              onClick={() => setActiveSection(sectionKey)}
              className="rounded-md px-2.5 py-1.5 text-xs text-muted-foreground transition-colors data-[state=active]:bg-background data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:shadow-sm hover:bg-background/70 hover:text-foreground"
            >
              {SECTION_COPY[sectionKey].title}
            </TabsPrimitive.Trigger>
          ))}
        </TabsPrimitive.List>

        <TabsPrimitive.Content value={activeSection} className="rounded-lg border bg-card p-4">
          <h3 className="text-sm font-medium">{section.title}</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {section.description}
          </p>

          {textField ? (
            <textarea
              aria-label={section.title}
              disabled={!hasProject}
              maxLength={10_000}
              value={currentDraft[textField]}
              onChange={(event) => {
                const value = event.target.value;
                updateDraft((current) => ({ ...current, [textField]: value }));
              }}
              placeholder={
                activeSection === "style"
                  ? "e.g. Cozy low-poly island, warm lighting, readable silhouettes..."
                  : activeSection === "conventions"
                    ? "e.g. Put server logic in ServerScriptService and shared modules in ReplicatedStorage..."
                    : activeSection === "architecture"
                      ? "e.g. RoundService (ServerScriptService) owns round state; MatchState (ReplicatedStorage) is read-only client state; RoundUpdate is the server-to-client RemoteEvent..."
                      : activeSection === "decisions"
                        ? "e.g. Rounds are 3 minutes because..."
                        : "e.g. Mobile-first; preserve current place paths; avoid more than..."
              }
              className={`${textAreaClass} disabled:cursor-not-allowed disabled:opacity-50`}
            />
          ) : (
            <div className="mt-3">
              <ul className="space-y-2" aria-label="Anti-patterns">
                {currentDraft.antiPatterns.map((item, index) => (
                  <li
                    key={`${index}:${item}`}
                    className="flex items-start gap-2 rounded-md border bg-background px-2.5 py-2"
                  >
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">
                      {item}
                    </span>
                    <button
                      type="button"
                      disabled={!hasProject}
                      aria-label={`Remove anti-pattern ${index + 1}`}
                      onClick={() =>
                        updateDraft((current) => ({
                          ...current,
                          antiPatterns: current.antiPatterns.filter(
                            (_, itemIndex) => itemIndex !== index,
                          ),
                        }))
                      }
                      className="shrink-0 rounded px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </li>
                ))}
                {currentDraft.antiPatterns.length === 0 ? (
                  <li className="rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground">
                    No anti-patterns added yet.
                  </li>
                ) : null}
              </ul>
              <div className="mt-3 flex gap-2">
                <input
                  aria-label="New anti-pattern"
                  disabled={!hasProject}
                  maxLength={500}
                  value={newAntiPattern}
                  onChange={(event) => setNewAntiPattern(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addAntiPattern();
                    }
                  }}
                  placeholder="Add a pattern or action to avoid..."
                  className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2.5 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={addAntiPattern}
                  disabled={!hasProject || !newAntiPattern.trim()}
                  className="h-8 rounded-md border px-3 text-sm transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Add
                </button>
              </div>
            </div>
          )}
          <div className="mt-4 border-t pt-3">
            <label htmlFor="memory-source" className="text-xs font-medium text-foreground">
              Source or evidence (optional)
            </label>
            <input
              id="memory-source"
              disabled={!hasProject}
              maxLength={500}
              value={freshness.source}
              onChange={(event) => {
                const source = event.target.value;
                updateDraft((current) => ({
                  ...current,
                  freshness: {
                    ...current.freshness,
                    [freshnessField]: { ...current.freshness[freshnessField], source },
                  },
                }));
              }}
              placeholder="e.g. ServerScriptService/RoundService; checked in Studio"
              className="mt-1 h-8 w-full rounded-md border bg-background px-2.5 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                {freshness.verifiedAt === null
                  ? "Not checked against the current project"
                  : `Last checked ${new Date(freshness.verifiedAt).toLocaleString()}`}
              </span>
              <button
                type="button"
                onClick={markSectionVerified}
                disabled={!hasProject}
                className="h-7 rounded-md border px-2.5 text-xs transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
              >
                I checked this against the current project
              </button>
            </div>
          </div>
        </TabsPrimitive.Content>
      </TabsPrimitive.Root>

      <footer className="mt-4 flex min-h-9 items-center justify-between gap-3">
        <div aria-live="polite" className="min-w-0 text-xs">
          {saveError ? (
            <span role="alert" className="text-destructive">
              {saveError}
            </span>
          ) : saved ? (
            <span className="text-muted-foreground">Saved for this project</span>
          ) : isDirty ? (
            <span className="text-muted-foreground">Unsaved changes</span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={!hasProject || !isDirty}
          className="h-8 shrink-0 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Save memory
        </button>
      </footer>
    </div>
  );
}
