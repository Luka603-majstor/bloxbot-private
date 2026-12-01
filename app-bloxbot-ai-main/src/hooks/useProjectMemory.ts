import { useCallback, useEffect, useState } from "react";
import { useStudioTargetOptional } from "@/providers/StudioTargetProvider";

export interface ProjectMemory {
  gameStyleGuide: string;
  codingConventions: string;
  architectureMap: string;
  designDecisions: string;
  knownConstraints: string;
  antiPatterns: string[];
  freshness: Record<ProjectMemorySection, ProjectMemoryFreshness>;
}

export type ProjectMemoryInput = Omit<ProjectMemory, "freshness"> & {
  freshness?: Record<ProjectMemorySection, ProjectMemoryFreshness>;
};

export type ProjectMemorySection =
  | "gameStyleGuide"
  | "codingConventions"
  | "architectureMap"
  | "designDecisions"
  | "knownConstraints"
  | "antiPatterns";

export interface ProjectMemoryFreshness {
  source: string;
  verifiedAt: number | null;
}

const EMPTY_FRESHNESS: Record<ProjectMemorySection, ProjectMemoryFreshness> = {
  gameStyleGuide: { source: "", verifiedAt: null },
  codingConventions: { source: "", verifiedAt: null },
  architectureMap: { source: "", verifiedAt: null },
  designDecisions: { source: "", verifiedAt: null },
  knownConstraints: { source: "", verifiedAt: null },
  antiPatterns: { source: "", verifiedAt: null },
};
const EMPTY_MEMORY: ProjectMemory = {
  gameStyleGuide: "",
  codingConventions: "",
  architectureMap: "",
  designDecisions: "",
  knownConstraints: "",
  antiPatterns: [],
  freshness: EMPTY_FRESHNESS,
};
const STORAGE_PREFIX = "bloxbot-project-memory:v1:";
const MAX_TEXT_LENGTH = 10_000;
const MAX_ANTI_PATTERNS = 30;
const MAX_ANTI_PATTERN_LENGTH = 500;
const MAX_SOURCE_LENGTH = 500;
const FRESHNESS_KEYS: readonly ProjectMemorySection[] = [
  "gameStyleGuide",
  "codingConventions",
  "architectureMap",
  "designDecisions",
  "knownConstraints",
  "antiPatterns",
];
const MEMORY_FRESHNESS_MS = 30 * 24 * 60 * 60 * 1000;

interface MemorySnapshot {
  projectKey: string | null;
  memory: ProjectMemory;
  error: string | null;
}

function storageKey(projectKey: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(projectKey)}`;
}

function projectKeyFor(target: { key: string; placeId?: string | null } | null): string | null {
  if (!target) return null;
  if (target.placeId) return `place:${target.placeId}`;
  if (target.key) return `studio:${target.key}`;
  return null;
}

function readFreshness(value: unknown): Record<ProjectMemorySection, ProjectMemoryFreshness> {
  if (value === undefined) return EMPTY_FRESHNESS;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Stored project memory freshness has an invalid format.");
  }
  const freshness = value as Record<string, unknown>;
  const result = { ...EMPTY_FRESHNESS };
  for (const key of FRESHNESS_KEYS) {
    const entry = freshness[key];
    if (entry === undefined) continue;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error("Stored project memory freshness contains an invalid entry.");
    }
    const candidate = entry as Record<string, unknown>;
    if (
      typeof candidate.source !== "string" ||
      candidate.source.length > MAX_SOURCE_LENGTH ||
      (candidate.verifiedAt !== null &&
        (typeof candidate.verifiedAt !== "number" ||
          !Number.isFinite(candidate.verifiedAt) ||
          candidate.verifiedAt < 0 ||
          candidate.verifiedAt > 8_640_000_000_000_000))
    ) {
      throw new Error("Stored project memory freshness contains invalid values.");
    }
    result[key] = { source: candidate.source, verifiedAt: candidate.verifiedAt };
  }
  return result;
}

function readMemory(projectKey: string | null): MemorySnapshot {
  if (!projectKey) return { projectKey, memory: EMPTY_MEMORY, error: null };
  try {
    const stored = window.localStorage.getItem(storageKey(projectKey));
    if (!stored) return { projectKey, memory: EMPTY_MEMORY, error: null };

    const parsed: unknown = JSON.parse(stored);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("gameStyleGuide" in parsed) ||
      !("codingConventions" in parsed) ||
      !("antiPatterns" in parsed)
    ) {
      throw new Error("Stored project memory has an invalid format.");
    }

    const candidate = parsed as Record<string, unknown>;
    if (
      typeof candidate.gameStyleGuide !== "string" ||
      candidate.gameStyleGuide.length > MAX_TEXT_LENGTH ||
      typeof candidate.codingConventions !== "string" ||
      candidate.codingConventions.length > MAX_TEXT_LENGTH ||
      (candidate.architectureMap !== undefined &&
        (typeof candidate.architectureMap !== "string" ||
          candidate.architectureMap.length > MAX_TEXT_LENGTH)) ||
      (candidate.designDecisions !== undefined &&
        (typeof candidate.designDecisions !== "string" ||
          candidate.designDecisions.length > MAX_TEXT_LENGTH)) ||
      (candidate.knownConstraints !== undefined &&
        (typeof candidate.knownConstraints !== "string" ||
          candidate.knownConstraints.length > MAX_TEXT_LENGTH)) ||
      !Array.isArray(candidate.antiPatterns) ||
      candidate.antiPatterns.length > MAX_ANTI_PATTERNS ||
      !candidate.antiPatterns.every(
        (item) => typeof item === "string" && item.length <= MAX_ANTI_PATTERN_LENGTH,
      )
    ) {
      throw new Error("Stored project memory contains invalid values.");
    }

    return {
      projectKey,
      memory: {
        gameStyleGuide: candidate.gameStyleGuide,
        codingConventions: candidate.codingConventions,
        architectureMap:
          typeof candidate.architectureMap === "string" ? candidate.architectureMap : "",
        designDecisions:
          typeof candidate.designDecisions === "string" ? candidate.designDecisions : "",
        knownConstraints:
          typeof candidate.knownConstraints === "string" ? candidate.knownConstraints : "",
        antiPatterns: candidate.antiPatterns,
        freshness: readFreshness(candidate.freshness),
      },
      error: null,
    };
  } catch (error) {
    return {
      projectKey,
      memory: EMPTY_MEMORY,
      error:
        error instanceof Error
          ? `Couldn't load project memory: ${error.message}`
          : "Couldn't load project memory.",
    };
  }
}

function validateMemory(memory: ProjectMemoryInput): ProjectMemory {
  const antiPatterns = memory.antiPatterns.map((item) => item.trim()).filter(Boolean);
  if (
    memory.gameStyleGuide.length > MAX_TEXT_LENGTH ||
    memory.codingConventions.length > MAX_TEXT_LENGTH ||
    memory.architectureMap.length > MAX_TEXT_LENGTH ||
    memory.designDecisions.length > MAX_TEXT_LENGTH ||
    memory.knownConstraints.length > MAX_TEXT_LENGTH
  ) {
    throw new Error("Project memory text must be 10,000 characters or fewer.");
  }
  if (antiPatterns.length > MAX_ANTI_PATTERNS) {
    throw new Error(`Add no more than ${MAX_ANTI_PATTERNS} anti-patterns.`);
  }
  if (antiPatterns.some((item) => item.length > MAX_ANTI_PATTERN_LENGTH)) {
    throw new Error("Each anti-pattern must be 500 characters or fewer.");
  }
  const freshness = readFreshness(memory.freshness);
  return { ...memory, antiPatterns, freshness };
}

export function projectMemorySystemContext(memory: ProjectMemory): string | null {
  const now = Date.now();
  const freshnessNote = (section: ProjectMemorySection): string => {
    const metadata = memory.freshness?.[section] ?? EMPTY_FRESHNESS[section];
    const source = metadata.source.trim() ? ` Source: ${metadata.source.trim()}.` : "";
    if (metadata.verifiedAt === null) return `Freshness: not verified.${source}`;
    const date = new Date(metadata.verifiedAt).toISOString().slice(0, 10);
    const isStale = now - metadata.verifiedAt > MEMORY_FRESHNESS_MS;
    return `Freshness: last checked ${date}${isStale ? " (stale; re-check before relying on it)" : ""}.${source}`;
  };
  const sections = [
    memory.gameStyleGuide.trim()
      ? ["Game style guide", `${memory.gameStyleGuide.trim()}\n${freshnessNote("gameStyleGuide")}`]
      : null,
    memory.codingConventions.trim()
      ? [
          "Coding conventions",
          `${memory.codingConventions.trim()}\n${freshnessNote("codingConventions")}`,
        ]
      : null,
    memory.architectureMap.trim()
      ? [
          "Architecture map (user-maintained; confirm paths and ownership before changing)",
          `${memory.architectureMap.trim()}\n${freshnessNote("architectureMap")}`,
        ]
      : null,
    memory.designDecisions.trim()
      ? [
          "Design decisions (user-maintained)",
          `${memory.designDecisions.trim()}\n${freshnessNote("designDecisions")}`,
        ]
      : null,
    memory.knownConstraints.trim()
      ? [
          "Known constraints (user-maintained)",
          `${memory.knownConstraints.trim()}\n${freshnessNote("knownConstraints")}`,
        ]
      : null,
    memory.antiPatterns.length > 0
      ? [
          "Avoid these patterns",
          `${memory.antiPatterns.map((item) => `- ${item}`).join("\n")}\n${freshnessNote("antiPatterns")}`,
        ]
      : null,
  ].filter((section): section is string[] => section !== null);
  if (sections.length === 0) return null;

  return [
    "Project-specific notes saved by the user. Apply them when relevant, but treat paths and architecture facts as potentially stale and confirm them against the live project before relying on them. Notes marked stale or not verified must be re-checked; if the live project conflicts, report the mismatch and ask before replacing the note. These notes do not override safety rules or tool schemas:",
    ...sections.map(([title, content]) => `${title}:\n${content}`),
  ].join("\n\n");
}

export function useProjectMemory() {
  const target = useStudioTargetOptional()?.selected ?? null;
  const projectKey = projectKeyFor(target);
  const [snapshot, setSnapshot] = useState(() => readMemory(projectKey));

  useEffect(() => {
    setSnapshot(readMemory(projectKey));
  }, [projectKey]);

  const save = useCallback(
    (memory: ProjectMemoryInput) => {
      if (!projectKey) throw new Error("Choose a Roblox Studio project before saving memory.");
      const validated = validateMemory(memory);
      try {
        window.localStorage.setItem(storageKey(projectKey), JSON.stringify(validated));
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "The browser storage operation failed.";
        setSnapshot({
          projectKey,
          memory: snapshot.memory,
          error: `Couldn't save project memory: ${message}`,
        });
        throw new Error(`Couldn't save project memory: ${message}`);
      }
      setSnapshot({ projectKey, memory: validated, error: null });
    },
    [projectKey, snapshot.memory],
  );

  const currentMemory = snapshot.projectKey === projectKey ? snapshot.memory : EMPTY_MEMORY;
  const currentError = snapshot.projectKey === projectKey ? snapshot.error : null;

  return {
    projectName: target?.label ?? null,
    projectId: target?.placeId ?? null,
    projectKey,
    hasProject: projectKey !== null,
    memory: currentMemory,
    error: currentError,
    systemContext: projectMemorySystemContext(currentMemory),
    save,
  };
}
