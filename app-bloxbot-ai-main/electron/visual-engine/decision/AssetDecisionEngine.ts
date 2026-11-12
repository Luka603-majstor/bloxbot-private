import type {
  AssetDecisionStrategy,
  AssetProvenance,
  AssetSearchCategory,
  AssetSearchQuery,
  PlanResolutionSummary,
  PlanValidationRequirement,
  VisualAssetRequest,
  VisualAssetType,
} from "../planner/VisualPlanTypes";
import type { RobloxCapabilityRegistry } from "../mcp/RobloxToolRegistry";
import { AssetSecurityInspector } from "./AssetSecurityInspector";

export interface DecisionEngineContext {
  registry: RobloxCapabilityRegistry;
  /** True only when the Asset Manager reports a live Blender bridge. */
  blenderAvailable: boolean;
  blenderVersion: string | null;
  assetManagerRunning: boolean;
}



/** One strategy that could serve a request, with why it ranked where it did. */
export interface StrategyCandidate {
  strategy: AssetDecisionStrategy;
  tool: string;
  provenance: AssetProvenance;
  /** 0-100. Higher wins; ties break on the fixed tier order. */
  score: number;
  reachable: boolean;
  rationale: string;
}

export interface AssetDecisionOutcome {
  strategy: AssetDecisionStrategy;
  recommendedTool: string;
  reason: string;
  provenance: AssetProvenance;
  fallbackStrategy?: AssetDecisionStrategy;
  requiresSafetyInspection: boolean;
  searchQuery?: AssetSearchQuery;
  /** Every strategy considered, best first, so the choice can be audited. */
  candidates: StrategyCandidate[];
  validationRequirements: PlanValidationRequirement[];
}

/** Request shape accepted by the decision engine. */
export interface DecisionRequest {
  name: string;
  assetType: VisualAssetType;
  prompt: string;
  category: string;
  isCustomGeometry?: boolean;
}

/**
 * Cameras, spawns and invisible bounds legitimately belong to primitive Parts;
 * searching a catalog for them would waste a call and give a worse result.
 */
export const PRIMITIVE_PART_TYPES = new Set([
  "invisible collision",
  "collision",
  "bounding box",
  "blockout",
  "spawn",
  "camera anchor",
]);

const SEARCH_CATEGORY_BY_ASSET_TYPE: Partial<Record<VisualAssetType, AssetSearchCategory>> = {
  complete_scene: "Model",
  building: "Model",
  individual_3d_asset: "Model",
  modular_component: "Model",
  character: "Model",
  surface_material: "Texture",
  texture: "Decal",
  animation: "Animation",
  visual_effect: "Decal",
  audio: "Audio",
};

/** Tool that generates this asset type directly, when Studio's MCP exposes one. */
const AI_GENERATION_TOOL_BY_ASSET_TYPE: Partial<Record<VisualAssetType, readonly string[]>> = {
  complete_scene: ["generate_scene"],
  building: ["generate_scene", "generate_mesh"],
  individual_3d_asset: ["generate_mesh", "generate_procedural_model"],
  modular_component: ["generate_mesh", "generate_procedural_model"],
  character: ["generate_avatar"],
  surface_material: ["generate_material"],
  texture: ["generate_texture"],
  visual_effect: [],
  animation: [],
  audio: [],
};

/** Tiers, broken in this order when scores tie. */
const TIER_ORDER: readonly AssetDecisionStrategy[] = [
  "strategy_a_search",
  "strategy_b_ai_generation",
  "strategy_c_blender",
  "strategy_d_modular",
];

const PROVENANCE: Record<AssetDecisionStrategy, AssetProvenance> = {
  strategy_a_search: "creator_store_search",
  strategy_b_ai_generation: "roblox_ai_generation",
  strategy_c_blender: "blender_bridge",
  strategy_d_modular: "modular_kit",
  strategy_unavailable: "unavailable",
};

/** Objects whose visual quality depends on being a real model, not a Part. */
const MODEL_FIRST_CATEGORIES = new Set([
  "nature",
  "props",
  "furniture",
  "vehicles",
  "characters",
  "roads",
  "urban",
  "props_and_decorations",
]);

const SEARCH_SPEED_SUFFIXES = ["free", "trees", "lamp", "bench", "chair", "car", "fence", "bush"];

/**
 * Asset Decision Engine.
 *
 * Scores the four acquisition strategies for every request against the live
 * capability registry and answers with the best reachable one. Two properties
 * matter: it never assumes a capability exists, and it never lets a visually
 * complex object fall through to primitive Parts while a better tier is reachable.
 */
export class AssetDecisionEngine {
  readonly securityInspector: AssetSecurityInspector;

  constructor() {
    this.securityInspector = new AssetSecurityInspector();
  }

  /** Every strategy for a request, best first, with scoring details. */
  evaluateCandidates(
    request: DecisionRequest,
    context: DecisionEngineContext,
  ): StrategyCandidate[] {
    const candidates = TIER_ORDER.map((strategy) =>
      this.scoreStrategy(strategy, request, context),
    );
    return candidates.sort((a, b) => {
      // Reachable strategies always outrank unreachable ones.
      if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return TIER_ORDER.indexOf(a.strategy) - TIER_ORDER.indexOf(b.strategy);
    });
  }

  /**
   * Chooses the strategy for one object.
   */
  decideStrategy(request: DecisionRequest, context: DecisionEngineContext): AssetDecisionOutcome {
    const candidates = this.evaluateCandidates(request, context);
    const chosen = candidates[0];
    const search = this.buildSearchQuery(request);
    if (!chosen?.reachable) {
      return {
        strategy: "strategy_unavailable",
        recommendedTool: "unavailable",
        reason:
          "No verified asset source or compatible generation capability is available. Do not construct this visual asset from primitive Parts; search for an approved source or ask the user how to proceed.",
        provenance: "unavailable",
        requiresSafetyInspection: false,
        candidates,
        validationRequirements: ["studio_target_verified"],
      };
    }

    return {
      strategy: chosen.strategy,
      recommendedTool: chosen.tool,
      reason: chosen.rationale,
      provenance: chosen.provenance,
      fallbackStrategy: candidates
        .slice(1)
        .find((candidate) => candidate.reachable)?.strategy,
      requiresSafetyInspection: chosen.strategy === "strategy_a_search",
      searchQuery: chosen.strategy === "strategy_a_search" ? search : undefined,
      candidates,
      validationRequirements: this.validationRequirements(
        request,
        chosen.strategy,
        chosen.tool,
      ),
    };
  }

  /**
   * True when nothing better than primitive Parts is reachable for this object.
   * Callers use it to warn rather than silently accept a Part-built result.
   */
  isPrimitivePartFallback(
    request: DecisionRequest,
    context: DecisionEngineContext,
  ): boolean {
    if (isPrimitivePartAppropriate(request)) return false;
    return !this.evaluateCandidates(request, context).some((candidate) => candidate.reachable);
  }

  /** Builds the Creator Store query a search strategy would issue. */
  buildSearchQuery(request: DecisionRequest): AssetSearchQuery {
    const category = SEARCH_CATEGORY_BY_ASSET_TYPE[request.assetType] ?? "Model";
    const keywords = tokenize(`${request.name} ${request.prompt} ${request.category}`)
      .filter((word) => word.length > 2)
      .slice(0, 8);
    return {
      keyword: request.name,
      assetType: category,
      freeOnly: true,
      keywords,
    };
  }

  /** Applies the engine to every request in a plan and records the mix. */
  resolvePlanStrategies(
    requests: VisualAssetRequest[],
    context: DecisionEngineContext,
  ): VisualAssetRequest[] {
    return requests.map((request) => {
      const outcome = this.decideStrategy(
        {
          name: request.name,
          assetType: request.assetType,
          prompt: request.prompt,
          category: request.category,
        },
        context,
      );
      return {
        ...request,
        strategy: outcome.strategy,
        strategyReason: outcome.reason,
        ...(outcome.recommendedTool === "unavailable"
          ? { selectedToolOrSource: undefined }
          : { selectedToolOrSource: outcome.recommendedTool }),
        referenceImages: request.referenceImages,
      };
    });
  }

  /** Counts what a resolved plan ended up using, for the quality report. */
  summarizeResolution(
    planId: string,
    requests: readonly VisualAssetRequest[],
  ): PlanResolutionSummary {
    const strategyCounts: Record<AssetDecisionStrategy, number> = {
      strategy_a_search: 0,
      strategy_b_ai_generation: 0,
      strategy_c_blender: 0,
      strategy_d_modular: 0,
      strategy_unavailable: 0,
    };
    let primitivePartOnlyRequests = 0;

    for (const request of requests) {
      strategyCounts[request.strategy] += 1;
      if (request.strategy === "strategy_d_modular" && !isPrimitivePartAppropriate(request)) {
        primitivePartOnlyRequests += 1;
      }
    }

    return {
      planId,
      totalRequests: requests.length,
      strategyCounts,
      primitivePartOnlyRequests,
      unresolvedRequests: requests
        .filter((request) => !request.selectedToolOrSource)
        .map((request) => request.name),
      visualStrategyApplied: requests.some(
        (request) =>
          request.strategy !== "strategy_d_modular" &&
          request.strategy !== "strategy_unavailable",
      ),
    };
  }

  private scoreStrategy(
    strategy: AssetDecisionStrategy,
    request: DecisionRequest,
    context: DecisionEngineContext,
  ): StrategyCandidate {
    switch (strategy) {
      case "strategy_a_search":
        return this.scoreSearch(request, context);
      case "strategy_b_ai_generation":
        return this.scoreAiGeneration(request, context);
      case "strategy_c_blender":
        return this.scoreBlender(request, context);
      case "strategy_d_modular":
        return this.scoreModular(request, context);
      case "strategy_unavailable":
        return {
          strategy,
          tool: "unavailable",
          provenance: PROVENANCE[strategy],
          score: 0,
          reachable: false,
          rationale: "No verified strategy is available.",
        };
    }
  }

  private scoreSearch(
    request: DecisionRequest,
    context: DecisionEngineContext,
  ): StrategyCandidate {
    const searchToolAvailable = context.registry.isToolUsable("search_asset");
    const assetType = request.assetType;
    const category = request.category.toLowerCase();
    const lower = `${request.name} ${request.prompt}`.toLowerCase();

    // Primitive-appropriate objects are never searched for.
    if (isPrimitivePartAppropriate(request)) {
      return {
        strategy: "strategy_a_search",
        tool: "search_asset",
        provenance: PROVENANCE.strategy_a_search,
        score: 0,
        reachable: false,
        rationale:
          "This object is technical structure (collision, bounds or a spawn) where a primitive Part is the correct representation.",
      };
    }

    let score = 50;
    if (MODEL_FIRST_CATEGORIES.has(category)) score += 20;
    if (assetType === "individual_3d_asset" || assetType === "modular_component") score += 12;
    if (assetType === "building") score += 4;
    if (assetType === "surface_material" || assetType === "texture") score += 6;
    if (assetType === "character") score -= 10; // catalog characters rarely match a rig spec
    if (assetType === "animation" || assetType === "audio") score += 10;
    if (SEARCH_SPEED_SUFFIXES.some((suffix) => lower.includes(suffix))) score += 6;
    // A full scene is many objects; assembling it from catalog search alone is slow.
    if (assetType === "complete_scene") score -= 25;
    if (request.isCustomGeometry || category === "vehicles") score -= 15;

    return {
      strategy: "strategy_a_search",
      tool: "search_asset",
      provenance: PROVENANCE.strategy_a_search,
      score: searchToolAvailable ? score : 0,
      reachable: searchToolAvailable,
      rationale: searchToolAvailable
        ? `Searching the Creator Store and local library for an existing ${assetType.replaceAll("_", " ")} keeps visual fidelity high and avoids rebuilding geometry from primitive Parts.`
        : "Asset search is not advertised by this Studio MCP build, so existing models cannot be looked up here.",
    };
  }

  private scoreAiGeneration(
    request: DecisionRequest,
    context: DecisionEngineContext,
  ): StrategyCandidate {
    const tools = AI_GENERATION_TOOL_BY_ASSET_TYPE[request.assetType] ?? ["generate_mesh"];
    const usable = tools.find((tool) => context.registry.isToolUsable(tool));
    const category = request.category.toLowerCase();

    let score = 55;
    if (request.assetType === "complete_scene") score += 25;
    if (request.assetType === "surface_material" || request.assetType === "texture") score += 20;
    if (request.assetType === "building") score += 8;
    if (MODEL_FIRST_CATEGORIES.has(category)) score -= 10;
    if (request.isCustomGeometry) score += 5;

    return {
      strategy: "strategy_b_ai_generation",
      tool: usable ?? tools[0] ?? "unavailable",
      provenance: PROVENANCE.strategy_b_ai_generation,
      score: usable ? score : 0,
      reachable: usable !== undefined,
      rationale: usable
        ? `Studio's MCP exposes '${usable}', which generates this directly inside the place without hand-building geometry.`
        : `No generation tool for a ${request.assetType.replaceAll("_", " ")} (${tools.join(", ")}) is advertised by this Studio MCP build.`,
    };
  }

  private scoreBlender(
    request: DecisionRequest,
    context: DecisionEngineContext,
  ): StrategyCandidate {
    const category = request.category.toLowerCase();
    let score = 35;
    if (request.isCustomGeometry) score += 45;
    if (category === "vehicles") score += 20;
    if (request.assetType === "building") score += 10;
    if (request.assetType === "complete_scene") score += 5;
    if (MODEL_FIRST_CATEGORIES.has(category)) score -= 15;
    if (request.assetType === "animation" || request.assetType === "audio") score -= 25;

    const version = context.blenderVersion ?? "detected";
    return {
      strategy: "strategy_c_blender",
      tool: "blender_bridge",
      provenance: PROVENANCE.strategy_c_blender,
      score: context.blenderAvailable ? score : 0,
      reachable: context.blenderAvailable,
      rationale: context.blenderAvailable
        ? `A live Blender bridge (${version}) is connected through the Asset Manager, so custom geometry and UV work can be authored properly.`
        : context.assetManagerRunning
          ? "Blender integration code exists, but no live Blender connection is reporting, so it is not used."
          : "The Asset Manager is not running, so Blender cannot be confirmed as connected.",
    };
  }

  private scoreModular(
    request: DecisionRequest,
    context: DecisionEngineContext,
  ): StrategyCandidate {
    const primitive = isPrimitivePartAppropriate(request);
    const tool = context.registry.isToolUsable("execute_luau") ? "execute_luau" : "unavailable";
    const reachable = primitive && tool !== "unavailable";
    return {
      strategy: "strategy_d_modular",
      tool,
      provenance: PROVENANCE.strategy_d_modular,
      score: primitive ? 95 : 0,
      reachable,
      rationale: !reachable && primitive
        ? "No Studio MCP generation or Luau execution tool is available for this request; do not treat a modular strategy as executable."
        : primitive
          ? "Studio's advertised execute_luau tool can create this simple technical Part or anchor."
          : "No verified modular kit is available. Luau execution alone does not make primitive Parts an appropriate substitute for this visual asset.",
    };
  }

  private validationRequirements(
    request: DecisionRequest,
    strategy: AssetDecisionStrategy,
    tool: string,
  ): PlanValidationRequirement[] {
    const requirements: PlanValidationRequirement[] = ["studio_target_verified"];
    if (strategy === "strategy_a_search") {
      // Third-party models can carry arbitrary scripts; never trust them blind.
      requirements.push("script_security_inspection");
    }
    if (tool === "generate_scene") {
      // A generated scene can insert content directly into the place.
      requirements.push("user_approval", "existing_children_preserved", "bounding_box_respected");
    }
    if (strategy === "strategy_c_blender" || strategy === "strategy_b_ai_generation") {
      requirements.push("collision_fidelity_set");
    }
    if (strategy === "strategy_d_modular" && !isPrimitivePartAppropriate(request)) {
      requirements.push("collision_fidelity_set");
    }
    return requirements;
  }
}

/**
 * Whether this object is technical structure rather than a visual asset.
 */
export function isPrimitivePartAppropriate(
  request: Pick<DecisionRequest, "name" | "prompt" | "category" | "assetType">,
): boolean {
  const haystack = `${request.name} ${request.prompt} ${request.category}`.toLowerCase();
  if (request.assetType === "complete_scene" || request.assetType === "building") return false;
  return [...PRIMITIVE_PART_TYPES].some((marker) => haystack.includes(marker));
}

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
