import type {
  BuildingSpecification,
  EnvironmentSpecification,
  MaterialSpecification,
} from "./VisualPlanTypes";

export interface PlacementVariation {
  positionOffset: [number, number, number];
  rotationYDegrees: number;
  scaleMultiplier: [number, number, number];
  materialVariantIndex: number;
}

/**
 * Procedural variation generator for natural vegetation and street props.
 * Prevents identical grids or unnatural repetitions in visual scenes.
 */
export function generateControlledVariations(
  count: number,
  baseSpacingStuds = 20,
  randomSeed = 42,
): PlacementVariation[] {
  const variations: PlacementVariation[] = [];

  let state = randomSeed;
  const pseudoRandom = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };

  for (let i = 0; i < count; i++) {
    // Jittered position offset (+/- 25% of spacing)
    const jitterX = (pseudoRandom() - 0.5) * baseSpacingStuds * 0.5;
    const jitterZ = (pseudoRandom() - 0.5) * baseSpacingStuds * 0.5;

    // Full 360 degree rotation variation for trees/props
    const rotY = Math.floor(pseudoRandom() * 360);

    // Height and width scaling variation (0.85x to 1.25x)
    const scaleBase = 0.85 + pseudoRandom() * 0.4;
    const scaleY = scaleBase * (0.95 + pseudoRandom() * 0.1);

    // Material variant selection
    const matIndex = Math.floor(pseudoRandom() * 4);

    variations.push({
      positionOffset: [jitterX, 0, jitterZ],
      rotationYDegrees: rotY,
      scaleMultiplier: [scaleBase, scaleY, scaleBase],
      materialVariantIndex: matIndex,
    });
  }

  return variations;
}

/**
 * Architectural composition validator.
 * Ensures a building spec complies with structural realism rules.
 */
export function validateBuildingComposition(building: BuildingSpecification): {
  realistic: boolean;
  issues: string[];
} {
  const issues: string[] = [];

  // Proportions check: single-story building shouldn't exceed 25 studs height per story
  const heightPerStory = building.heightStuds / Math.max(1, building.stories);
  if (heightPerStory < 9) {
    issues.push(
      `Building '${building.name}' story height (${heightPerStory.toFixed(1)} studs) is too low for standard Roblox avatars (min 10-14 studs).`,
    );
  }
  if (heightPerStory > 30) {
    issues.push(
      `Building '${building.name}' story height (${heightPerStory.toFixed(1)} studs) is disproportionately tall.`,
    );
  }

  // Foundation check
  if (!building.foundationType) {
    issues.push(`Building '${building.name}' lacks a foundation specification.`);
  }

  // Architectural detail check
  if (!building.structuralElements.hasExteriorTrim) {
    issues.push(`Building '${building.name}' lacks exterior trim or cornice details.`);
  }

  if (building.exteriorMaterials.length < 2) {
    issues.push(
      `Building '${building.name}' has fewer than 2 exterior materials (monolithic texture appearance).`,
    );
  }

  return {
    realistic: issues.length === 0,
    issues,
  };
}

/**
 * Environment composition validator.
 * Validates roads, lighting, terrain, and foliage harmony.
 */
export function validateEnvironmentComposition(env: EnvironmentSpecification): {
  realistic: boolean;
  issues: string[];
} {
  const issues: string[] = [];

  // Roads validation
  if (env.roadsAndPathways.hasRoads) {
    if (!env.roadsAndPathways.hasCurbs) {
      issues.push("Roads are missing curbs between roadway and sidewalk.");
    }
    if (!env.roadsAndPathways.hasSidewalks) {
      issues.push("Urban/suburban street layout is missing pedestrian sidewalks.");
    }
    if (!env.roadsAndPathways.hasRoadMarkings) {
      issues.push("Asphalt roadways are missing lane markings and pedestrian crossings.");
    }
  }

  // Foliage validation
  if (env.vegetation.density !== "sparse" && env.vegetation.treeVarieties.length < 2) {
    issues.push("Vegetation lacks variety: At least 2-3 tree species or variations are required to prevent artificial patterns.");
  }

  // Lighting & Atmosphere
  if (env.timeOfDay === "night" && env.atmosphere.brightness > 1.5) {
    issues.push("Night atmosphere brightness is unrealistically high.");
  }

  return {
    realistic: issues.length === 0,
    issues,
  };
}

/**
 * Standard realistic Roblox PBR surface presets.
 */
export const REALISTIC_SURFACE_PRESETS: Readonly<Record<string, MaterialSpecification>> = {
  weathered_asphalt: {
    id: "mat_asphalt_01",
    name: "Weathered Asphalt with Cracks",
    baseColor: "#2A2D30",
    pbrTextureType: "diffuse",
    roughness: 0.85,
    metalness: 0.05,
    surfaceImperfections: true,
  },
  brushed_concrete_sidewalk: {
    id: "mat_concrete_01",
    name: "Brushed Concrete Sidewalk",
    baseColor: "#A5A8AC",
    pbrTextureType: "diffuse",
    roughness: 0.75,
    metalness: 0.0,
    tileRate: [4, 4],
  },
  limestone_facade: {
    id: "mat_limestone_01",
    name: "Chiseled European Limestone",
    baseColor: "#DDD6C7",
    pbrTextureType: "diffuse",
    roughness: 0.8,
    metalness: 0.0,
    surfaceImperfections: true,
  },
  terracotta_roof_tile: {
    id: "mat_roof_terracotta_01",
    name: "Spanish Terracotta S-Tile",
    baseColor: "#BF5B30",
    pbrTextureType: "diffuse",
    roughness: 0.7,
    metalness: 0.0,
    tileRate: [6, 6],
  },
  modern_tinted_glass: {
    id: "mat_glass_modern",
    name: "Low-E Architectural Tinted Glass",
    baseColor: "#3A4D59",
    roughness: 0.05,
    metalness: 0.1,
    transparency: 0.65,
    reflectance: 0.4,
  },
  mossy_forest_rock: {
    id: "mat_forest_rock",
    name: "Granite Rock with Lichen and Moss",
    baseColor: "#4A5243",
    pbrTextureType: "diffuse",
    roughness: 0.9,
    metalness: 0.0,
    surfaceImperfections: true,
  },
};
