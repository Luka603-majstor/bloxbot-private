import type {
  AssetDecisionStrategy,
  VisualAssetRequest,
  VisualAssetType,
} from "../planner/VisualPlanTypes";
import type { RobloxCapabilityRegistry } from "../mcp/RobloxToolRegistry";
import { AssetSecurityInspector } from "./AssetSecurityInspector";

export interface DecisionEngineContext {
  registry: RobloxCapabilityRegistry;
  blenderAvailable: boolean;
  blenderVersion: string | null;
  assetManagerRunning: boolean;
}

export interface AssetDecisionOutcome {
  strategy: AssetDecisionStrategy;
  recommendedTool: string;
  reason: string;
  fallbackStrategy?: AssetDecisionStrategy;
  requiresSafetyInspection: boolean;
  searchQuery?: {
    keyword: string;
    assetType: "Model" | "Decal" | "MeshPart" | "Audio";
    freeOnly: boolean;
  };
}

/**
 * Intelligent Asset Decision Engine.
 * Evaluates requested visual objects against the 4-tier hierarchy to prevent
 * primitive-part-overuse and ensure high visual fidelity.
 */
export class AssetDecisionEngine {
  readonly securityInspector: AssetSecurityInspector;

  constructor() {
    this.securityInspector = new AssetSecurityInspector();
  }

  /**
   * Evaluates the best asset creation or acquisition strategy for an object request.
   */
  decideStrategy(
    request: {
      name: string;
      assetType: VisualAssetType;
      prompt: string;
      category: string;
      isCustomGeometry?: boolean;
    },
    context: DecisionEngineContext,
  ): AssetDecisionOutcome {
    const { name, assetType, prompt, category, isCustomGeometry } = request;
    const lower = `${name} ${prompt} ${category}`.toLowerCase();

    // 1. Complete Scene Generation -> Strategy B (generate_scene) if available
    if (assetType === "complete_scene") {
      if (context.registry.isToolUsable("generate_scene")) {
        return {
          strategy: "strategy_b_ai_generation",
          recommendedTool: "generate_scene",
          reason: "Roblox Studio MCP exposes 'generate_scene', allowing AI generation of cohesive environment layouts.",
          requiresSafetyInspection: false,
        };
      }
      return {
        strategy: "strategy_d_modular",
        recommendedTool: "modular_assembler",
        reason: "'generate_scene' is not exposed in this Studio MCP build; assembling the scene using modular road, building, and foliage assets.",
        requiresSafetyInspection: false,
      };
    }

    // 2. Textures / Materials -> Strategy B if generate_material/generate_texture is available, else Strategy A
    if (assetType === "surface_material" || assetType === "texture") {
      const tool = assetType === "surface_material" ? "generate_material" : "generate_texture";
      if (context.registry.isToolUsable(tool)) {
        return {
          strategy: "strategy_b_ai_generation",
          recommendedTool: tool,
          reason: `Roblox Studio MCP exposes '${tool}' to generate high-resolution PBR surface textures directly.`,
          requiresSafetyInspection: false,
        };
      }
      return {
        strategy: "strategy_a_search",
        recommendedTool: "search_asset",
        reason: `Direct texture generation tool is unavailable; searching high-quality PBR textures or decals in the asset catalog.`,
        requiresSafetyInspection: false,
        searchQuery: {
          keyword: `${name} PBR texture`,
          assetType: "Decal",
          freeOnly: true,
        },
      };
    }

    // 3. Custom Complex Geometry / Vehicles / Models -> Strategy C (Blender) if available & requested
    if (
      (isCustomGeometry || category === "vehicles" || lower.includes("custom model") || lower.includes("mesh assembly")) &&
      context.blenderAvailable
    ) {
      return {
        strategy: "strategy_c_blender",
        recommendedTool: "blender_bridge",
        reason: `Blender (${context.blenderVersion ?? "detected"}) is connected. Using Blender bridge for complex custom 3D geometry and clean UV topology.`,
        requiresSafetyInspection: false,
      };
    }

    // 4. Standard 3D Props, Nature, Common Architecture -> Strategy A (Search existing high quality assets)
    const isStandardPropOrNature =
      category === "props" ||
      category === "nature" ||
      category === "roads" ||
      lower.includes("tree") ||
      lower.includes("lamp") ||
      lower.includes("bench") ||
      lower.includes("chair") ||
      lower.includes("car") ||
      lower.includes("fence");

    if (isStandardPropOrNature) {
      return {
        strategy: "strategy_a_search",
        recommendedTool: "search_asset",
        reason: `High visual fidelity is best achieved by finding verified high-quality Creator Store / local library models rather than primitive parts.`,
        requiresSafetyInspection: true,
        searchQuery: {
          keyword: name,
          assetType: "Model",
          freeOnly: true,
        },
      };
    }

    // 5. Direct 3D Mesh AI Generation -> Strategy B (generate_mesh) if available
    if (context.registry.isToolUsable("generate_mesh")) {
      return {
        strategy: "strategy_b_ai_generation",
        recommendedTool: "generate_mesh",
        reason: "Roblox Studio MCP exposes 'generate_mesh' for direct 3D model generation from prompt.",
        requiresSafetyInspection: false,
      };
    }

    // 6. Strategy C (Blender) as next fallback if available
    if (context.blenderAvailable) {
      return {
        strategy: "strategy_c_blender",
        recommendedTool: "blender_bridge",
        reason: "Neither search nor direct mesh generation was ideal; using connected Blender for geometry modeling.",
        requiresSafetyInspection: false,
      };
    }

    // 7. Strategy D (Modular Asset Construction)
    return {
      strategy: "strategy_d_modular",
      recommendedTool: "modular_assembler",
      reason: "Constructing from modular architectural components and using primitive Parts strictly for bounding boxes, collision, and simple structural anchors.",
      requiresSafetyInspection: false,
    };
  }

  /**
   * Applies the decision engine to an array of VisualAssetRequests.
   */
  resolvePlanStrategies(
    requests: VisualAssetRequest[],
    context: DecisionEngineContext,
  ): VisualAssetRequest[] {
    return requests.map((req) => {
      const outcome = this.decideStrategy(
        {
          name: req.name,
          assetType: req.assetType,
          prompt: req.prompt,
          category: req.category,
        },
        context,
      );

      return {
        ...req,
        strategy: outcome.strategy,
        strategyReason: outcome.reason,
        selectedToolOrSource: outcome.recommendedTool,
      };
    });
  }
}
