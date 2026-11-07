/**
 * Strongly typed data structures for the BloxBot Visual Planner and Decision Engine.
 */

export type RealismLevel = "stylized" | "semi_realistic" | "photorealistic" | "roblox_classic";

export type VisualAssetType =
  | "complete_scene"
  | "building"
  | "individual_3d_asset"
  | "modular_component"
  | "surface_material"
  | "texture"
  | "character"
  | "animation"
  | "visual_effect"
  | "audio";

export type AssetDecisionStrategy =
  | "strategy_a_search"
  | "strategy_b_ai_generation"
  | "strategy_c_blender"
  | "strategy_d_modular";

export interface BoundingBox3D {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
}

export interface MaterialSpecification {
  id: string;
  name: string;
  baseColor: string;
  pbrTextureType?: "diffuse" | "normal" | "roughness" | "metalness" | "ambient_occlusion";
  roughness: number; // 0.0 to 1.0
  metalness: number; // 0.0 to 1.0
  transparency?: number;
  reflectance?: number;
  tileRate?: [number, number];
  surfaceImperfections?: boolean;
  textureAssetId?: string;
}

export interface BuildingSpecification {
  id: string;
  name: string;
  architecturalStyle: string;
  footprint: [number, number]; // width x length in studs
  stories: number;
  heightStuds: number;
  foundationType: "concrete_slab" | "raised_brick" | "stone_base" | "stilts";
  structuralElements: {
    hasExteriorTrim: boolean;
    hasBalconies: boolean;
    hasGutters: boolean;
    hasACUnits: boolean;
    windowFrameStyle: string;
    roofStyle: "gable" | "flat_parapet" | "hipped" | "mansard" | "dome";
    entranceStyle: string;
  };
  exteriorMaterials: MaterialSpecification[];
  interiorAccessible: boolean;
  lightingFixtures: string[];
}

export interface EnvironmentSpecification {
  geographicalSetting: string;
  architecturalStyle: string;
  timeOfDay: "dawn" | "midday" | "golden_hour" | "sunset" | "night" | "overcast";
  weather: "clear" | "rainy" | "foggy" | "stormy" | "snowy";
  atmosphere: {
    fogDensity: number;
    fogColor: string;
    haze: number;
    ambientColor: string;
    outdoorAmbientColor: string;
    brightness: number;
    shadowSoftness: number;
  };
  terrain: {
    biome: string;
    elevationVariation: number;
    hasWaterBody: boolean;
    waterType?: "ocean" | "lake" | "river" | "puddle";
    baseMaterial: string;
  };
  vegetation: {
    biome: string;
    density: "sparse" | "moderate" | "dense";
    treeVarieties: string[];
    groundCover: string[];
    heightVariation: [number, number]; // min, max multiplier
  };
  roadsAndPathways: {
    hasRoads: boolean;
    surfaceType: "asphalt" | "cobblestone" | "dirt_trail" | "concrete_pavement";
    hasCurbs: boolean;
    hasSidewalks: boolean;
    hasRoadMarkings: boolean;
    hasCrossings: boolean;
    laneCount?: number;
  };
}

export interface CharacterSpecification {
  id: string;
  name: string;
  characterType: "r15" | "r6" | "custom_rig";
  role: "player" | "npc_vendor" | "npc_enemy" | "civilian";
  appearance: {
    heightScale: number;
    widthScale: number;
    proportions: string;
    clothingStyle: string;
  };
  animations: string[];
}

export interface AnimationSpecification {
  id: string;
  name: string;
  targetRigType: "r15" | "r6" | "custom";
  actionType: "idle" | "walk" | "run" | "jump" | "interaction" | "combat";
  loop: boolean;
  durationSeconds: number;
}

export interface VFXSpecification {
  id: string;
  name: string;
  category: "weather" | "particles" | "lighting_fx" | "post_processing" | "destruction";
  emitterProps: {
    texture?: string;
    rate: number;
    lifetime: [number, number];
    speed: [number, number];
    color: string;
  };
}

export interface AudioSpecification {
  id: string;
  name: string;
  category: "ambient_loop" | "sfx" | "footstep" | "ui";
  soundId?: string;
  volume: number;
  looped: boolean;
}

export interface VisualAssetRequest {
  id: string;
  name: string;
  assetType: VisualAssetType;
  prompt: string;
  category: string;
  dimensions?: [number, number, number];
  placementPosition?: [number, number, number];
  placementRotation?: [number, number, number];
  strategy: AssetDecisionStrategy;
  strategyReason: string;
  selectedToolOrSource?: string;
  referenceImages?: string[];
  materials?: MaterialSpecification[];
}

export interface VisualQualityReport {
  overallScore: number; // 0 to 100
  compositionChecks: {
    proportionAccuracy: boolean;
    architecturalConsistency: boolean;
    materialVariationSatisfied: boolean;
    lightingBalance: boolean;
    foliageDiversityMet: boolean;
    repetitionAvoided: boolean;
  };
  performanceBudgets: {
    estimatedTriangles: number;
    maxRecommendedTriangles: number;
    drawCallEstimate: number;
    isStreamingEnabledRecommended: boolean;
    withinBudgets: boolean;
  };
  recommendations: string[];
}

export interface VisualScenePlan {
  id: string;
  title: string;
  description: string;
  realismLevel: RealismLevel;
  dimensions: BoundingBox3D;
  environment: EnvironmentSpecification;
  buildings: BuildingSpecification[];
  assetRequests: VisualAssetRequest[];
  characters: CharacterSpecification[];
  animations: AnimationSpecification[];
  vfx: VFXSpecification[];
  audio: AudioSpecification[];
  qualityReport: VisualQualityReport;
  createdAt: number;
}
