import type { MessageWithParts } from "@/types";

export interface GameBlueprintZone {
  id: string;
  name: string;
  description: string;
  bounds: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
  };
}

export interface GameBlueprintRoute {
  id: string;
  name: string;
  from: string;
  to: string;
  waypoints: Array<{ x: number; y: number; z: number }>;
}

export interface GameBlueprintDependency {
  assetId: string;
  dependsOnAssetIds: string[];
  reason: string;
}

export interface GameBlueprintAsset {
  id: string;
  name: string;
  className: string;
  path: string;
  task: string;
}

export interface GameBlueprintCriterion {
  id: string;
  description: string;
  verification: "studio" | "playtest";
  assetIds: string[];
}

export interface GameBlueprint {
  coreGameplayLoop: string;
  zones: GameBlueprintZone[];
  playerRoutes: GameBlueprintRoute[];
  dependencies: GameBlueprintDependency[];
  visualRequirements: string[];
  assetList: GameBlueprintAsset[];
  acceptanceCriteria: GameBlueprintCriterion[];
}

export const BLUEPRINT_TAG = "bloxbot-blueprint";
export const MAX_BLUEPRINT_ASSETS = 40;
const MAX_BLUEPRINT_TEXT = 2_000;
const MAX_BLUEPRINT_ITEMS = 30;
const BLUEPRINT_PATTERN = new RegExp(
  String.raw`<${BLUEPRINT_TAG}>([\s\S]*?)<\/${BLUEPRINT_TAG}>`,
  "g",
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, limit = 500): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= limit ? trimmed : null;
}

function vector(value: unknown): { x: number; y: number; z: number } | null {
  if (!isRecord(value)) return null;
  const { x, y, z } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof z !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z) ||
    Math.abs(x) > 10_000_000 ||
    Math.abs(y) > 10_000_000 ||
    Math.abs(z) > 10_000_000
  ) {
    return null;
  }
  return { x, y, z };
}

function stringList(value: unknown, maxItems: number, maxLength: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const items = value.map((item) => text(item, maxLength));
  return items.every((item): item is string => item !== null) ? items : null;
}

function pathText(value: unknown): string | null {
  const path = text(value, 512);
  if (!path) return null;
  const normalized = path.replace(/^game\./, "");
  if (
    normalized.startsWith(".") ||
    normalized.endsWith(".") ||
    normalized.includes("..") ||
    normalized.split(".").some((segment) => !segment.trim())
  ) {
    return null;
  }
  return normalized;
}

function uniqueIds(items: readonly { id: string }[]): boolean {
  return new Set(items.map((item) => item.id)).size === items.length;
}

export function parseGameBlueprint(value: unknown): GameBlueprint | null {
  if (!isRecord(value)) return null;
  const coreGameplayLoop = text(value.coreGameplayLoop, MAX_BLUEPRINT_TEXT);
  const rawZones = value.zones;
  const rawRoutes = value.playerRoutes;
  const rawDependencies = value.dependencies;
  const rawAssets = value.assetList;
  const rawCriteria = value.acceptanceCriteria;
  const visualRequirements = stringList(value.visualRequirements, MAX_BLUEPRINT_ITEMS, 500);

  if (
    !coreGameplayLoop ||
    !Array.isArray(rawZones) ||
    rawZones.length > MAX_BLUEPRINT_ITEMS ||
    !Array.isArray(rawRoutes) ||
    rawRoutes.length > MAX_BLUEPRINT_ITEMS ||
    !Array.isArray(rawDependencies) ||
    rawDependencies.length > MAX_BLUEPRINT_ASSETS ||
    !Array.isArray(rawAssets) ||
    rawAssets.length > MAX_BLUEPRINT_ASSETS ||
    !Array.isArray(rawCriteria) ||
    rawCriteria.length > MAX_BLUEPRINT_ITEMS ||
    !visualRequirements
  ) {
    return null;
  }

  const zones: GameBlueprintZone[] = [];
  for (const raw of rawZones) {
    if (!isRecord(raw) || !isRecord(raw.bounds)) return null;
    const id = text(raw.id, 80);
    const name = text(raw.name, 120);
    const description = text(raw.description, 500);
    const min = vector(raw.bounds.min);
    const max = vector(raw.bounds.max);
    if (
      !id ||
      !name ||
      !description ||
      !min ||
      !max ||
      min.x > max.x ||
      min.y > max.y ||
      min.z > max.z
    ) {
      return null;
    }
    zones.push({ id, name, description, bounds: { min, max } });
  }

  const playerRoutes: GameBlueprintRoute[] = [];
  for (const raw of rawRoutes) {
    if (!isRecord(raw) || !Array.isArray(raw.waypoints) || raw.waypoints.length > 20) return null;
    const id = text(raw.id, 80);
    const name = text(raw.name, 120);
    const from = text(raw.from, 120);
    const to = text(raw.to, 120);
    const waypoints: Array<{ x: number; y: number; z: number }> = [];
    for (const rawPoint of raw.waypoints) {
      const point = vector(rawPoint);
      if (!point) return null;
      waypoints.push(point);
    }
    if (!id || !name || !from || !to) return null;
    playerRoutes.push({
      id,
      name,
      from,
      to,
      waypoints,
    });
  }

  const assetList: GameBlueprintAsset[] = [];
  for (const raw of rawAssets) {
    if (!isRecord(raw)) return null;
    const id = text(raw.id, 80);
    const name = text(raw.name, 120);
    const className = text(raw.className, 100);
    const path = pathText(raw.path);
    const task = text(raw.task, 200);
    if (!id || !name || !className || !path || !task) return null;
    assetList.push({ id, name, className, path, task });
  }

  const dependencies: GameBlueprintDependency[] = [];
  for (const raw of rawDependencies) {
    if (!isRecord(raw)) return null;
    const assetId = text(raw.assetId, 80);
    const dependsOnAssetIds = stringList(raw.dependsOnAssetIds, MAX_BLUEPRINT_ASSETS, 80);
    const reason = text(raw.reason, 300);
    if (!assetId || !dependsOnAssetIds || !reason) return null;
    dependencies.push({ assetId, dependsOnAssetIds, reason });
  }

  const acceptanceCriteria: GameBlueprintCriterion[] = [];
  for (const raw of rawCriteria) {
    if (!isRecord(raw)) return null;
    const id = text(raw.id, 80);
    const description = text(raw.description, 300);
    const assetIds = stringList(raw.assetIds, MAX_BLUEPRINT_ASSETS, 80);
    if (
      !id ||
      !description ||
      !assetIds ||
      (raw.verification !== "studio" && raw.verification !== "playtest")
    ) {
      return null;
    }
    acceptanceCriteria.push({
      id,
      description,
      verification: raw.verification,
      assetIds,
    });
  }

  if (
    !uniqueIds(zones) ||
    !uniqueIds(playerRoutes) ||
    !uniqueIds(assetList) ||
    !uniqueIds(acceptanceCriteria)
  ) {
    return null;
  }
  const assetIds = new Set(assetList.map((asset) => asset.id));
  if (
    dependencies.some(
      (dependency) =>
        !assetIds.has(dependency.assetId) ||
        dependency.dependsOnAssetIds.some((id) => !assetIds.has(id)),
    ) ||
    acceptanceCriteria.some((criterion) => criterion.assetIds.some((id) => !assetIds.has(id)))
  ) {
    return null;
  }

  return {
    coreGameplayLoop,
    zones,
    playerRoutes,
    dependencies,
    visualRequirements,
    assetList,
    acceptanceCriteria,
  };
}

export function gameBlueprintFromMessages(
  messages: readonly MessageWithParts[],
  latestUserTimestamp: number,
): GameBlueprint | null {
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    if (
      !message ||
      message.info.role !== "assistant" ||
      message.info.time.created < latestUserTimestamp
    ) {
      continue;
    }
    const textParts = message.parts
      .filter(
        (part): part is Extract<(typeof message.parts)[number], { type: "text" }> =>
          part.type === "text",
      )
      .map((part) => part.text);
    const textContent = textParts.join("\n");
    const blocks = [...textContent.matchAll(BLUEPRINT_PATTERN)];
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      const source = blocks[index]?.[1];
      if (!source || source.length > 32_000) continue;
      try {
        const blueprint = parseGameBlueprint(JSON.parse(source));
        if (blueprint) return blueprint;
      } catch {}
    }
  }
  return null;
}

export function hideGameBlueprintMarkup(textContent: string): string {
  return textContent
    .replace(BLUEPRINT_PATTERN, "")
    .replace(new RegExp(`<${BLUEPRINT_TAG}>[\\s\\S]*$`), "")
    .trim();
}

export function shouldRequestGameBlueprint(userText: string): boolean {
  const asksToBuild = /\b(build|create|make|design|implement|develop|plan)\b/i.test(userText);
  const gameTopic = /\b(game|roblox|map|world|level|quest|obby|simulator|tycoon|arena)\b/i.test(
    userText,
  );
  const complexScope =
    /\b(complex|full|complete|entire|open[\s-]world|multi(?:ple)?|system|progression|gameplay loop|zones?|regions?|routes?|economy|inventory|combat|multiplayer|quests?)\b/i.test(
      userText,
    ) || userText.length >= 400;
  return asksToBuild && gameTopic && complexScope;
}

const GENRE_ACCEPTANCE_CHECKS: readonly { pattern: RegExp; genre: string; checks: string[] }[] = [
  {
    pattern: /\b(round[\s-]?based|rounds?|matches?|arena)\b/i,
    genre: "round-based",
    checks: [
      "Test round start, active play, end, and intermission transitions, including a player joining or leaving mid-round.",
      "Verify the server owns round state and reward eligibility; reject duplicate or late reward requests.",
      "Check countdowns, respawns, team assignment, and cleanup when a round ends or is cancelled.",
    ],
  },
  {
    pattern: /\bsimulators?\b/i,
    genre: "simulator",
    checks: [
      "Verify collection, upgrade cost, multipliers, and rebirth math on the server with boundary and repeat-request cases.",
      "Check inventory and progression persistence across rejoin, including failed saves and duplicate reward attempts.",
      "Test progression pacing and UI feedback at early and late progression values without trusting client-submitted totals.",
    ],
  },
  {
    pattern: /\bobb(?:y|ies)\b/i,
    genre: "obby",
    checks: [
      "Test checkpoint activation, death/respawn, reset, and continued progress from the correct checkpoint.",
      "Verify finish completion and rewards on the server; test touching the goal repeatedly and out of order.",
      "Check hazards, moving platforms, and checkpoint access for both normal movement and respawn edge cases.",
    ],
  },
  {
    pattern: /\btycoons?\b/i,
    genre: "tycoon",
    checks: [
      "Test plot claiming, ownership isolation, leaving/rejoining, and two players attempting to claim the same plot.",
      "Verify purchase prices, prerequisites, currency deductions, and purchase rewards on the server under repeated requests.",
      "Check income accrual and persistence boundaries; ensure one player's purchases and production never affect another plot.",
    ],
  },
  {
    pattern: /\b(rpg|role[\s-]?playing|roleplay|quest(?:ing)?|dungeon crawler)\b/i,
    genre: "RPG",
    checks: [
      "Test quest start, progress, completion, abandonment, and duplicate reward claims against server-owned state.",
      "Verify inventory/equipment ownership and combat damage, cooldowns, range, and target validity on the server.",
      "Check save/load, respawn, party boundaries, and migration/failure behavior for persistent character progression.",
    ],
  },
];

export function gameGenreAcceptanceChecks(
  userText: string,
): Array<{ genre: string; checks: string[] }> {
  return GENRE_ACCEPTANCE_CHECKS.filter(({ pattern }) => pattern.test(userText)).map(
    ({ genre, checks }) => ({ genre, checks: [...checks] }),
  );
}

export function gameBlueprintInstruction(userText = ""): string {
  const genreChecks = gameGenreAcceptanceChecks(userText);
  return [
    "For complex Roblox game/build requests only, include one structured blueprint in your normal assistant response before making Studio changes. Do not make a separate planning call or create a blueprint for simple requests.",
    `Wrap one valid JSON object in <${BLUEPRINT_TAG}>...</${BLUEPRINT_TAG}> and keep it out of ordinary prose. Use exactly these fields: coreGameplayLoop (string); zones (array of {id,name,description,bounds:{min:{x,y,z},max:{x,y,z}}}); playerRoutes (array of {id,name,from,to,waypoints:[{x,y,z}]}); dependencies (array of {assetId,dependsOnAssetIds:[assetId],reason}); visualRequirements (array of explicit constraints/references); assetList (array of {id,name,className,path,task}); acceptanceCriteria (array of {id,description,verification:"studio"|"playtest",assetIds:[assetId]}).`,
    "Use concrete Roblox hierarchy paths and finite coordinates. Asset task must exactly match a todowrite step title; list only intended changes, not existing assets unless they are relevant targets. A studio criterion must be objectively checkable from listed instance existence; gameplay behavior belongs to playtest. Keep the blueprint concise, at most 40 assets, 30 zones/routes/criteria, and omit it if the request is not complex.",
    ...(genreChecks.length > 0
      ? [
          `Tailor playtest acceptance checks to the detected genre(s): ${genreChecks
            .map(({ genre, checks }) => `${genre}: ${checks.join(" ")}`)
            .join(" ")}`,
          "Do not apply a genre checklist unless that genre is present in the request; include only relevant checks as playtest criteria and mark unavailable tests Not testable.",
        ]
      : []),
  ].join(" ");
}
