import type { AssetSearchCategory, AssetSearchQuery } from "../planner/VisualPlanTypes";

/**
 * One result as Studio's `search_asset` reported it. Everything is optional
 * because the MCP build decides which fields it returns; nothing here is invented.
 */
export interface RawAssetSearchResult {
  id?: string | number;
  assetId?: string | number;
  name?: string;
  title?: string;
  creatorName?: string;
  creator?: string | { name?: string };
  /** Studio may report price as a number, as a string, or as a range. */
  price?: number | string;
  cost?: number | string;
  isFree?: boolean;
  free?: boolean;
  assetType?: string;
  type?: string;
  description?: string;
  tags?: string[];
  likes?: number;
  favorites?: number;
  updatedAt?: string;
  createdAt?: string;
}

export interface RankedAsset {
  id: string;
  name: string;
  creator: string | null;
  assetType: string | null;
  priceRobux: number | null;
  free: boolean;
  /** 0-100 relevance and quality estimate. */
  score: number;
  relevance: number;
  quality: number;
  reasons: string[];
  raw: RawAssetSearchResult;
}

export interface AssetSearchRankingOptions {
  /** Only keep results that can be used without payment. */
  freeOnly?: boolean;
  /** Asset category the request needs; mismatches rank lower, never higher. */
  requiredType?: AssetSearchCategory;
  limit?: number;
}

const TYPE_ALIASES: Record<string, AssetSearchCategory[]> = {
  model: ["Model"],
  mesh: ["MeshPart", "Model"],
  meshpart: ["MeshPart", "Model"],
  package: ["Model"],
  decal: ["Decal", "Texture"],
  image: ["Decal", "Texture"],
  texture: ["Texture", "Decal"],
  audio: ["Audio"],
  sound: ["Audio"],
  animation: ["Animation"],
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "with",
  "and",
  "for",
  "of",
  "in",
  "on",
  "realistic",
  "high",
  "quality",
  "detailed",
  "model",
]);

/** Studio reports price inconsistently; read every shape it can take. */
export function parsePrice(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const numbers = value.match(/\d+(?:\.\d+)?/g);
  if (!numbers) return null;
  const parsed = numbers.map(Number);
  // A range such as "0 - 100" is priced by its lower bound.
  return Math.min(...parsed);
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function relevanceFor(raw: RawAssetSearchResult, query: AssetSearchQuery): {
  score: number;
  reasons: string[];
} {
  const reasons: string[] = [];
  const name = normalize(String(raw.name ?? raw.title ?? ""));
  const description = normalize(String(raw.description ?? ""));
  const tags = (raw.tags ?? []).map((tag) => normalize(tag));
  const terms = [
    ...normalize(query.keyword).split(" "),
    ...query.keywords.map(normalize).flatMap((keyword) => keyword.split(" ")),
  ].filter((term) => term.length > 1 && !STOP_WORDS.has(term));

  const unique = [...new Set(terms)];
  if (unique.length === 0) return { score: 50, reasons };

  let matched = 0;
  for (const term of unique) {
    if (name.includes(term)) {
      matched += 2;
      continue;
    }
    if (tags.some((tag) => tag.includes(term))) {
      matched += 1.5;
      continue;
    }
    if (description.includes(term)) matched += 0.5;
  }

  const ratio = Math.min(1, matched / (unique.length * 2));
  const score = Math.round(ratio * 100);
  if (ratio >= 0.75) reasons.push(`Matches most keywords (${unique.length} terms).`);
  else if (ratio >= 0.4) reasons.push("Matches some keywords.");
  else reasons.push("Weak keyword match for the request.");
  return { score, reasons };
}

function qualityFor(raw: RawAssetSearchResult): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 50;

  const likes = typeof raw.likes === "number" && Number.isFinite(raw.likes) ? raw.likes : null;
  const favorites =
    typeof raw.favorites === "number" && Number.isFinite(raw.favorites) ? raw.favorites : null;
  const popularity = likes ?? favorites;
  if (popularity !== null && popularity > 0) {
    // log scale: 10 likes is meaningfully better than 0, 1000 not 100x better than 10.
    score += Math.min(30, Math.round(Math.log10(popularity + 1) * 12));
    reasons.push(`Adoption signal: ${popularity} likes/favorites.`);
  }

  const updated = raw.updatedAt ? Date.parse(raw.updatedAt) : Number.NaN;
  if (Number.isFinite(updated)) {
    const yearsOld = (Date.now() - updated) / (365 * 24 * 60 * 60 * 1000);
    if (yearsOld <= 2) {
      score += 10;
      reasons.push("Updated recently.");
    } else if (yearsOld >= 6) {
      score -= 10;
      reasons.push("Not updated in over six years.");
    }
  }

  if (typeof raw.creator === "object" && raw.creator !== null) {
    if (raw.creator.name) reasons.push(`Published by ${raw.creator.name}.`);
  } else if (typeof raw.creatorName === "string" && raw.creatorName) {
    reasons.push(`Published by ${raw.creatorName}.`);
  }

  return { score: Math.max(0, Math.min(100, score)), reasons };
}

/**
 * Filters and ranks the results of a real `search_asset` call.
 *
 * Filtering is deliberately conservative: a result whose price cannot be read is
 * dropped when free assets are required, because guessing "probably free" is how
 * a paid asset gets used by accident.
 */
export function rankAssetSearchResults(
  results: readonly RawAssetSearchResult[],
  query: AssetSearchQuery,
  options: AssetSearchRankingOptions = {},
): RankedAsset[] {
  const limit = options.limit ?? 10;
  const requiredType = options.requiredType;
  const ranked: RankedAsset[] = [];

  for (const raw of results) {
    const id = raw.id ?? raw.assetId;
    if (id === undefined || id === null || String(id).trim() === "") continue;

    const price = parsePrice(raw.price ?? raw.cost);
    const explicitlyFree = raw.isFree === true || raw.free === true;
    const free = explicitlyFree || price === 0;
    if ((options.freeOnly ?? query.freeOnly) && !free) continue;

    const reportedType = String(raw.assetType ?? raw.type ?? "").trim();
    let typeScore = 50;
    if (requiredType && reportedType) {
      const aliases = TYPE_ALIASES[normalize(reportedType)] ?? [];
      if (aliases.includes(requiredType)) {
        typeScore = 100;
      } else {
        // A wrong asset type can still be useful (a mesh for a model), but only
        // when the alias table says so; otherwise it is a genuine mismatch.
        typeScore = 0;
      }
    }

    const relevance = relevanceFor(raw, query);
    const quality = qualityFor(raw);
    const reasons = [...relevance.reasons, ...quality.reasons];
    if (typeScore === 100) reasons.push(`Cancels a matching ${requiredType} result.`);
    if (typeScore === 0) reasons.push(`Asset type '${reportedType}' does not fit ${requiredType}.`);

    const score = Math.round(relevance.score * 0.55 + quality.score * 0.25 + typeScore * 0.2);

    ranked.push({
      id: String(id),
      name: String(raw.name ?? raw.title ?? `Asset ${String(id)}`),
      creator:
        typeof raw.creator === "string"
          ? raw.creator
          : (raw.creator?.name ?? raw.creatorName ?? null),
      assetType: reportedType || null,
      priceRobux: price,
      free,
      score,
      relevance: relevance.score,
      quality: quality.score,
      reasons,
      raw,
    });
  }

  return ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit);
}

/**
 * Stable identity for duplicate detection across searches: the same store asset
 * must never be inserted twice into one plan.
 */
export function assetIdentity(result: Pick<RankedAsset, "id" | "assetType">): string {
  return `${normalize(result.assetType ?? "unknown")}:${result.id}`;
}
