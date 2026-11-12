function generateId(prefix: string): string {
  const uuid = typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${uuid}`;
}
import type {
  BoundingBox3D,
  BuildingSpecification,
  EnvironmentSpecification,
  RealismLevel,
  VisualAssetRequest,
  VisualQualityReport,
  VisualScenePlan,
} from "./VisualPlanTypes";
import {
  REALISTIC_SURFACE_PRESETS,
  validateBuildingComposition,
  validateEnvironmentComposition,
} from "./RealisticEnvironmentRules";
import { planSceneSections } from "./SceneSectionPlanner";
import { enhanceVisualPrompt } from "./VisualPromptIntelligence";

export interface ScenePlanningOptions {
  dimensions?: [number, number, number]; // width, height, length in studs (default [256, 128, 256])
  realismLevel?: RealismLevel;
  architecturalStyle?: string;
  geographicalSetting?: string;
  timeOfDay?: EnvironmentSpecification["timeOfDay"];
  weather?: EnvironmentSpecification["weather"];
}

/**
 * Intelligent Visual Scene Planner.
 * Transforms natural language requests into structured, production-ready scene plans.
 */
export class VisualScenePlanner {
  /**
   * Plans a complete visual scene from a prompt.
   */
  planScene(description: string, options: ScenePlanningOptions = {}): VisualScenePlan {
    const id = generateId("plan");
    const lower = description.toLowerCase();

    // 1. Detect Realism Level
    const realismLevel: RealismLevel =
      options.realismLevel ??
      (lower.includes("photoreal") || lower.includes("ultra realistic")
        ? "photorealistic"
        : lower.includes("stylized") || lower.includes("cartoon") || lower.includes("low poly")
          ? "stylized"
          : lower.includes("classic")
            ? "roblox_classic"
            : "semi_realistic");

    // 2. Detect Style and Geography
    const architecturalStyle =
      options.architecturalStyle ??
      (lower.includes("european")
        ? "European Traditional"
        : lower.includes("modern")
          ? "Contemporary Modern"
          : lower.includes("cyberpunk") || lower.includes("sci-fi")
            ? "Futuristic Cyberpunk"
            : lower.includes("medieval")
              ? "Medieval Gothic"
              : lower.includes("suburban")
                ? "American Suburban"
                : "Realistic Urban");

    const geographicalSetting =
      options.geographicalSetting ??
      (lower.includes("coastal") || lower.includes("beach")
        ? "Coastal Temperate"
        : lower.includes("desert")
          ? "Arid Desert"
          : lower.includes("mountain") || lower.includes("alpine")
            ? "Alpine Mountain"
            : lower.includes("forest")
              ? "Dense Woodland"
              : "Urban Temperate Valley");

    // 3. Dimensions
    const dimensions: BoundingBox3D = {
      min: [-(options.dimensions?.[0] ?? 256) / 2, 0, -(options.dimensions?.[2] ?? 256) / 2],
      max: [(options.dimensions?.[0] ?? 256) / 2, options.dimensions?.[1] ?? 128, (options.dimensions?.[2] ?? 256) / 2],
      size: [options.dimensions?.[0] ?? 256, options.dimensions?.[1] ?? 128, options.dimensions?.[2] ?? 256],
    };

    // 4. Environment & Lighting
    const timeOfDay = options.timeOfDay ?? (lower.includes("sunset") ? "sunset" : lower.includes("night") ? "night" : "golden_hour");
    const weather = options.weather ?? (lower.includes("rain") ? "rainy" : lower.includes("fog") ? "foggy" : "clear");

    const environment: EnvironmentSpecification = {
      geographicalSetting,
      architecturalStyle,
      timeOfDay,
      weather,
      atmosphere: {
        fogDensity: weather === "foggy" ? 0.08 : weather === "rainy" ? 0.04 : 0.015,
        fogColor: timeOfDay === "sunset" ? "#E89B6C" : timeOfDay === "night" ? "#0A101D" : "#CCDDF0",
        haze: weather === "foggy" ? 0.6 : 0.15,
        ambientColor: timeOfDay === "night" ? "#1B2230" : "#8A94A0",
        outdoorAmbientColor: timeOfDay === "sunset" ? "#CC8866" : "#A0B4C8",
        brightness: timeOfDay === "night" ? 0.8 : timeOfDay === "sunset" ? 1.8 : 2.5,
        shadowSoftness: 0.35,
      },
      terrain: {
        biome: geographicalSetting,
        elevationVariation: lower.includes("mountain") ? 80 : 15,
        hasWaterBody: lower.includes("river") || lower.includes("lake") || lower.includes("coastal"),
        waterType: lower.includes("ocean") ? "ocean" : lower.includes("lake") ? "lake" : "river",
        baseMaterial: lower.includes("desert") ? "Sand" : "Grass",
      },
      vegetation: {
        biome: geographicalSetting,
        density: lower.includes("dense") || lower.includes("forest") ? "dense" : "moderate",
        treeVarieties: ["Temperate Birch", "Broadleaf Oak", "Scots Pine"],
        groundCover: ["Fern Cluster", "Wild Grass", "Smooth River Pebbles"],
        heightVariation: [0.85, 1.3],
      },
      roadsAndPathways: {
        hasRoads: !lower.includes("wilderness") && !lower.includes("island without roads"),
        surfaceType: lower.includes("cobblestone") ? "cobblestone" : "asphalt",
        hasCurbs: true,
        hasSidewalks: true,
        hasRoadMarkings: true,
        hasCrossings: true,
        laneCount: 2,
      },
    };

    // 5. Buildings
    const buildings: BuildingSpecification[] = [];
    if (!lower.includes("pure nature") && !lower.includes("empty forest")) {
      const primaryBuilding: BuildingSpecification = {
        id: generateId("bld"),
        name: `${architecturalStyle} Main Structure`,
        architecturalStyle,
        footprint: [48, 64],
        stories: lower.includes("apartment") || lower.includes("tall") ? 4 : 2,
        heightStuds: lower.includes("apartment") || lower.includes("tall") ? 52 : 28,
        foundationType: "concrete_slab",
        structuralElements: {
          hasExteriorTrim: true,
          hasBalconies: true,
          hasGutters: true,
          hasACUnits: true,
          windowFrameStyle: "Double-hung mullion framing",
          roofStyle: lower.includes("modern") ? "flat_parapet" : "gable",
          entranceStyle: "Portico entry with concrete steps and exterior lantern",
        },
        exteriorMaterials: [
          REALISTIC_SURFACE_PRESETS.limestone_facade,
          REALISTIC_SURFACE_PRESETS.brushed_concrete_sidewalk,
          REALISTIC_SURFACE_PRESETS.modern_tinted_glass,
        ],
        interiorAccessible: true,
        lightingFixtures: ["Exterior Entrance Sconce", "Foyer Chandelier", "Wall Wash Lights"],
      };
      buildings.push(primaryBuilding);
    }

    // 6. Asset Requests (Structured requests for Decision Engine)
    const assetRequests: VisualAssetRequest[] = [];

    // Complete Scene request if applicable
    if (lower.includes("city") || lower.includes("street") || lower.includes("village") || lower.includes("neighborhood") || lower.includes("scene")) {
      const enhanced = enhanceVisualPrompt(description, "urban");
      assetRequests.push({
        id: generateId("req"),
        name: "Environment Layout",
        assetType: "complete_scene",
        prompt: enhanced.enhancedPrompt,
        category: "urban",
        dimensions: [dimensions.size[0], 20, dimensions.size[2]],
        placementPosition: [0, 0, 0],
        strategy: "strategy_b_ai_generation",
        strategyReason: "Complete environment layout benefits from Studio's generate_scene tool or modular street assemblies.",
        selectedToolOrSource: "generate_scene",
      });
    }

    // Road & Sidewalk elements
    if (environment.roadsAndPathways.hasRoads) {
      assetRequests.push({
        id: generateId("req"),
        name: "Standard 2-Lane Asphalt Roadway with Curbs",
        assetType: "modular_component",
        prompt: "Modular straight asphalt street section with concrete curbs and white dashed center lane marking",
        category: "roads",
        dimensions: [32, 2, 64],
        strategy: "strategy_d_modular",
        strategyReason: "Roads are best constructed from high-quality modular road segments with accurate collision.",
        selectedToolOrSource: "modular_road_kit",
        materials: [REALISTIC_SURFACE_PRESETS.weathered_asphalt, REALISTIC_SURFACE_PRESETS.brushed_concrete_sidewalk],
      });
    }

    // Street furniture / Props
    assetRequests.push({
      id: generateId("req"),
      name: "Cast Iron Streetlamp with Luminaire",
      assetType: "individual_3d_asset",
      prompt: "Victorian or modern urban streetlamp with frosted glass luminaire fixture and mounting bracket",
      category: "props",
      dimensions: [4, 16, 4],
      strategy: "strategy_a_search",
      strategyReason: "High-quality streetlights exist in the asset catalog and local library; search first.",
      selectedToolOrSource: "search_asset",
    });

    // Vegetation
    if (environment.vegetation.density !== "sparse") {
      assetRequests.push({
        id: generateId("req"),
        name: "Realistic Mature Oak Tree",
        assetType: "individual_3d_asset",
        prompt: "Mature oak tree with textured bark trunk and tiered leafy canopy branches",
        category: "nature",
        dimensions: [16, 24, 16],
        strategy: "strategy_a_search",
        strategyReason: "Natural foliage meshes with optimized triangle counts are best sourced from verified asset collections.",
        selectedToolOrSource: "search_asset",
      });
    }

    // 7. Visual Quality & Performance Report
    const bldValidation = buildings.map(validateBuildingComposition);
    const envValidation = validateEnvironmentComposition(environment);

    const allBuildingIssues = bldValidation.flatMap((v) => v.issues);
    const allEnvIssues = envValidation.issues;
    const allIssues = [...allBuildingIssues, ...allEnvIssues];

    const estimatedTriangles = buildings.length * 7500 + assetRequests.length * 1200 + 15000;
    const maxRecommended = 150_000;

    const qualityReport: VisualQualityReport = {
      overallScore: Math.max(60, 100 - allIssues.length * 8),
      compositionChecks: {
        proportionAccuracy: !allBuildingIssues.some((i) => i.includes("disproportionate") || i.includes("too low")),
        architecturalConsistency: true,
        materialVariationSatisfied: !allBuildingIssues.some((i) => i.includes("fewer than 2")),
        lightingBalance: !allEnvIssues.some((i) => i.includes("brightness")),
        foliageDiversityMet: !allEnvIssues.some((i) => i.includes("variety")),
        repetitionAvoided: true,
      },
      performanceBudgets: {
        estimatedTriangles,
        maxRecommendedTriangles: maxRecommended,
        drawCallEstimate: Math.floor(estimatedTriangles / 250),
        isStreamingEnabledRecommended: estimatedTriangles > 80_000,
        withinBudgets: estimatedTriangles <= maxRecommended,
      },
      recommendations: allIssues.length > 0 ? allIssues : [
        "Plan adheres to realistic architectural rules and balanced lighting.",
        "Use controlled rotation/scale variation when placing repeated props.",
      ],
    };

    const isInterior = /\b(interior|room|house|apartment|home|building interior)\b/.test(lower);
    const isOpenArea = /\b(forest|wilderness|island|park|field|desert|mountain|landscape)\b/.test(lower);
    const sectionPlan = planSceneSections({
      planId: id,
      description,
      dimensions,
      scope: isInterior ? "interior" : isOpenArea ? "open_area" : "complete_scene",
      realismLevel,
      singleArea: isOpenArea && dimensions.size[0] <= 320 && dimensions.size[2] <= 320,
      containerRoot: "Workspace.GeneratedScene",
      supportingAssets: assetRequests.map((request) => request.name),
      promptFor: (section) => enhanceVisualPrompt(
        `${description}. Generate only ${section.label} within the supplied bounding box; do not create content outside it.`,
        isInterior ? "interiors" : isOpenArea ? "nature" : "urban",
      ).enhancedPrompt,
    });

    return {
      id,
      title: description.slice(0, 48),
      description,
      realismLevel,
      dimensions,
      sectioning: sectionPlan.sectioning,
      sections: sectionPlan.sections,
      environment,
      buildings,
      assetRequests,
      characters: [],
      animations: [],
      vfx: weather === "rainy" ? [{
        id: "vfx_rain_01",
        name: "Atmospheric Rain Particles",
        category: "weather",
        emitterProps: {
          rate: 150,
          lifetime: [1.2, 1.8],
          speed: [45, 60],
          color: "#A0B5C8",
        },
      }] : [],
      audio: [
        {
          id: "aud_ambient_01",
          name: `${geographicalSetting} Ambient Soundscape`,
          category: "ambient_loop",
          volume: 0.5,
          looped: true,
        },
      ],
      qualityReport,
      gameplayRequirements: [],
      performanceRequirements: [
        `Keep estimated triangle count at or below ${maxRecommended.toLocaleString()} per scene plan.`,
        ...(estimatedTriangles > 80_000 ? ["Enable streaming for the generated environment."] : []),
      ],
      createdAt: Date.now(),
    };
  }
}
