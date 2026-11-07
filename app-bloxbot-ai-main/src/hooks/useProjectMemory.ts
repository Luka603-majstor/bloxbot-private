import { useCallback, useEffect, useState } from "react";
import { useStudioTargetOptional } from "@/providers/StudioTargetProvider";

export interface ProjectMemory {
  gameStyleGuide: string;
  codingConventions: string;
  antiPatterns: string[];
}

const EMPTY_MEMORY: ProjectMemory = {
  gameStyleGuide: "",
  codingConventions: "",
  antiPatterns: [],
};
const STORAGE_PREFIX = "bloxbot-project-memory:v1:";
const MAX_TEXT_LENGTH = 10_000;
const MAX_ANTI_PATTERNS = 30;
const MAX_ANTI_PATTERN_LENGTH = 500;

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
        antiPatterns: candidate.antiPatterns,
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

function validateMemory(memory: ProjectMemory): ProjectMemory {
  const antiPatterns = memory.antiPatterns.map((item) => item.trim()).filter(Boolean);
  if (
    memory.gameStyleGuide.length > MAX_TEXT_LENGTH ||
    memory.codingConventions.length > MAX_TEXT_LENGTH
  ) {
    throw new Error("Project memory text must be 10,000 characters or fewer.");
  }
  if (antiPatterns.length > MAX_ANTI_PATTERNS) {
    throw new Error(`Add no more than ${MAX_ANTI_PATTERNS} anti-patterns.`);
  }
  if (antiPatterns.some((item) => item.length > MAX_ANTI_PATTERN_LENGTH)) {
    throw new Error("Each anti-pattern must be 500 characters or fewer.");
  }
  return { ...memory, antiPatterns };
}

export function projectMemorySystemContext(memory: ProjectMemory): string | null {
  const sections = [
    memory.gameStyleGuide.trim() ? ["Game style guide", memory.gameStyleGuide.trim()] : null,
    memory.codingConventions.trim()
      ? ["Coding conventions", memory.codingConventions.trim()]
      : null,
    memory.antiPatterns.length > 0
      ? ["Avoid these patterns", memory.antiPatterns.map((item) => `- ${item}`).join("\n")]
      : null,
  ].filter((section): section is string[] => section !== null);
  if (sections.length === 0) return null;

  return [
    "Project-specific guidance saved by the user. Apply it when relevant to this Roblox project:",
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
    (memory: ProjectMemory) => {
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
