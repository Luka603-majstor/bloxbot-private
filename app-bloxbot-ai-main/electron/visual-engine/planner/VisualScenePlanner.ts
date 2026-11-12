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
  VisualAssetType,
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
    const isUrbanScene = /\b(city|street|avenue|highway|village|neighborhood|town|district)\b/.test(lower);
    const isNatureScene = /\b(forest|wilderness|island|park|field|desert|mountain|landscape|nature)\b/.test(lower);
    const isComponentRequest =
      /\b(modular component|building component|wall segment|roof segment|facade panel|road segment|tile segment)\b/.test(lower);
    const isInteriorRequest = /\b(interior|room|inside|indoor)\b/.test(lower);
    const isSceneRequest =
      !isComponentRequest &&
      (isUrbanScene ||
        isNatureScene ||
        isInteriorRequest ||
        /\b(environment|scene|map|level|world|area|road|path|trail)\b/.test(lower));
    const isBuildingRequest =
      /\b(building|house|home|apartment|shop|store|restaurant|cafe|bakery|garage|factory|skyscraper|castle|church|cathedral)\b/.test(lower);
    const primaryAssetType: VisualAssetType = isSceneRequest
      ? "complete_scene"
      : isComponentRequest
        ? "modular_component"
        : /\b(texture|decal)\b/.test(lower)
            ? "texture"
            : /\b(material|surface)\b/.test(lower)
              ? "surface_material"
              : /\b(animation|animate|walk cycle|idle cycle)\b/.test(lower)
                ? "animation"
                : /\b(vfx|visual effect|particle effect|fire effect|smoke effect)\b/.test(lower)
                  ? "visual_effect"
                  : /\b(character|avatar|npc)\b/.test(lower)
                    ? "character"
                    : isBuildingRequest
                      ? "building"
                      : /\b(audio|sound|music)\b/.test(lower)
                        ? "audio"
                        : "individual_3d_asset";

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
        hasRoads: isUrbanScene || /\b(road|path|trail|street)\b/.test(lower),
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
    const shouldPlanBuildings =
      !isInteriorRequest &&
      (primaryAssetType === "building" ||
        (isSceneRequest &&
          (isBuildingRequest ||
            (isUrbanScene && /\b(buildings|architecture|downtown|cityscape)\b/.test(lower)))));
    if (shouldPlanBuildings) {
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

    const addRequest = (
      name: string,
      assetType: VisualAssetType,
      prompt: string,
      category: string,
      dimensionsForAsset?: [number, number, number],
    ) => assetRequests.push({
      id: generateId("req"),
      name,
      assetType,
      prompt,
      category,
      ...(dimensionsForAsset ? { dimensions: dimensionsForAsset } : {}),
      placementPosition: [0, 0, 0],
      strategy: "strategy_unavailable",
      strategyReason: "Resolve against live asset and generation capabilities before selecting an executable strategy.",
    });

    if (isSceneRequest) {
      const promptCategory = isInteriorRequest
        ? "interiors"
        : isNatureScene
          ? "nature"
          : "urban";
      const enhanced = enhanceVisualPrompt(description, promptCategory);
      assetRequests.push({
        id: generateId("req"),
        name: "Environment Section",
        assetType: "complete_scene",
        prompt: enhanced.enhancedPrompt,
        category: promptCategory,
        dimensions: [dimensions.size[0], 20, dimensions.size[2]],
        placementPosition: [0, 0, 0],
        strategy: "strategy_unavailable",
        strategyReason: "Resolve against live scene-generation capabilities; do not assume generate_scene is available.",
      });
    } else {
      const promptCategory =
        primaryAssetType === "building"
          ? "architecture"
          : primaryAssetType === "surface_material" || primaryAssetType === "texture"
            ? "props"
            : primaryAssetType === "character"
              ? "character_environments"
              : primaryAssetType === "individual_3d_asset" && /\b(vehicle|car|truck|bike|boat)\b/.test(lower)
                ? "vehicles"
                : primaryAssetType === "individual_3d_asset" && /\b(tree|plant|flower|bush|rock|fern)\b/.test(lower)
                  ? "nature"
                : "props";
      addRequest(
        description.slice(0, 80),
        primaryAssetType,
        enhanceVisualPrompt(description, promptCategory).enhancedPrompt,
        promptCategory,
        dimensions.size,
      );
    }

    if (
      isSceneRequest &&
      environment.roadsAndPathways.hasRoads &&
      (isUrbanScene || /\b(road|street|highway)\b/.test(lower))
    ) {
      addRequest(
        "Roadway and Sidewalk Section",
        "modular_component",
        "Road section matching the requested environment, including appropriate pavement, curbs, accessible sidewalks, markings, and drainage.",
        "roads",
        [32, 2, 64],
      );
      assetRequests[assetRequests.length - 1].materials = [
        REALISTIC_SURFACE_PRESETS.weathered_asphalt,
        REALISTIC_SURFACE_PRESETS.brushed_concrete_sidewalk,
      ];
    }

    if (isSceneRequest && buildings.length > 0) {
      addRequest(
        buildings[0].name,
        "building",
        enhanceVisualPrompt(
          `${description}; create a coherent ${buildings[0].architecturalStyle} building with the planned footprint, story count, facade materials, roof, windows, entrances, and exterior fixtures.`,
          "architecture",
        ).enhancedPrompt,
        "architecture",
        [buildings[0].footprint[0], buildings[0].heightStuds, buildings[0].footprint[1]],
      );
    }

    if (isUrbanScene && /\b(street|city|urban|downtown|village|neighborhood)\b/.test(lower)) {
      addRequest(
        "Street Furniture Set",
        "individual_3d_asset",
        "A cohesive, environment-appropriate street furniture prop selected to complement the requested architecture and scale.",
        "props",
        [4, 16, 4],
      );
    }

    if (isNatureScene && /\b(tree|trees|forest|woods|woodland|grove|vegetation)\b/.test(lower)) {
      addRequest(
        "Environment Vegetation Asset",
        "individual_3d_asset",
        "A varied, biome-appropriate vegetation asset with a distinct silhouette, optimized geometry, and natural material variation.",
        "nature",
        [16, 24, 16],
      );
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

    const isInterior = isInteriorRequest;
    const isOpenArea = /\b(forest|wilderness|island|park|field|desert|mountain|landscape)\b/.test(lower);
    const sectionPlan = planSceneSections({
      planId: id,
      description,
      dimensions,
      scope: isInterior ? "interior" : isOpenArea ? "open_area" : "complete_scene",
      realismLevel,
      singleArea:
        (isOpenArea || !isSceneRequest) &&
        dimensions.size[0] <= 320 &&
        dimensions.size[2] <= 320,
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
      primaryAssetType,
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
