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
  | "strategy_d_modular"
  | "strategy_unavailable";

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

export type AssetSearchCategory =
  | "Model"
  | "MeshPart"
  | "Decal"
  | "Texture"
  | "Audio"
  | "Animation";

/**
 * The Creator Store query a plan would run for a request. Kept beside the plan
 * types because both the planner output and the search ranker speak it.
 */
export interface AssetSearchQuery {
  keyword: string;
  assetType?: AssetSearchCategory;
  freeOnly: boolean;
  /** Relevance keywords sent alongside the main term. */
  keywords: string[];
}

/**
 * Where an object comes from. These are the four tiers of the decision hierarchy;
 * a plan records the tier it chose so the asset mix stays auditable and never
 * silently collapses into primitive-part construction.
 */
export type AssetProvenance =
  | "creator_store_search"
  | "local_library"
  | "roblox_ai_generation"
  | "blender_bridge"
  | "modular_kit"
  | "unavailable";

export interface AssetGenerationJob {
  id: string;
  studioId: string;
  toolName: string;
  parameters: Record<string, unknown>;
  promptSignature: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  startedAt: number;
  finishedAt: number | null;
  externalJobId?: string | null;
  resultPayload: unknown | null;
  error: string | null;
  statusMessage?: string;
}

/**
 * A goal that has to be met when a chosen strategy runs. The planner states
 * measurable obligations so callers can check the result instead of trusting it.
 */
export type PlanValidationRequirement =
  | "studio_target_verified"
  | "existing_children_preserved"
  | "user_approval"
  | "script_security_inspection"
  | "bounding_box_respected"
  | "collision_fidelity_set";

/** How a scene plan was cut into generation sections. */
export interface SceneSectionSummary {
  /** Which sectioning rule ran: room height, section grid, or single open area. */
  rule: "interior_room" | "section_grid" | "single_area";
  purpose: string;
}

export type SectionPurpose =
  | "open_area"
  | "lot"
  | "block"
  | "interior_room"
  | "ground_plane";

/**
 * One spatial slice of a scene. Every section carries its own bounding box,
 * position and placement instructions so it can execute separately.
 */
export interface SceneSection {
  id: string;
  label: string;
  /** Index in reading order; sections are generated in this order. */
  order: number;
  purpose: SectionPurpose;
  bounds: BoundingBox3D;
  /** World position of the section's center, in studs. */
  position: [number, number, number];
  /** Folder the section's content should be grouped under once generated. */
  containerPath: string;
  prompt: string;
  referenceImages?: string[];
  supportingAssets: string[];
  requireUserApproval: boolean;
  validationRequirements: PlanValidationRequirement[];
  /** Set once the owning job has started or completed. */
  generationJobId?: string;
}

export interface VisualScenePlan {
  id: string;
  title: string;
  description: string;
  primaryAssetType: VisualAssetType;
  realismLevel: RealismLevel;
  dimensions: BoundingBox3D;
  /** The split decision for this scene, so callers never re-derive it. */
  sectioning: SceneSectionSummary;
  /** Every section the scene is generated in, in generation order. */
  sections: SceneSection[];
  environment: EnvironmentSpecification;
  buildings: BuildingSpecification[];
  assetRequests: VisualAssetRequest[];
  characters: CharacterSpecification[];
  animations: AnimationSpecification[];
  vfx: VFXSpecification[];
  audio: AudioSpecification[];
  qualityReport: VisualQualityReport;
  /** Requirements for the experience itself, kept apart from its assets. */
  gameplayRequirements: string[];
  performanceRequirements: string[];
  createdAt: number;
}

/** Result of resolving a plan against live capabilities. */
export interface PlanResolutionSummary {
  planId: string;
  totalRequests: number;
  /** Requests per chosen strategy, for detecting primitive-part overuse. */
  strategyCounts: Record<AssetDecisionStrategy, number>;
  /** Objects left with no better option than primitive Parts. */
  primitivePartOnlyRequests: number;
  unresolvedRequests: string[];
  /** True when at least one request is handled by anything other than primitives. */
  visualStrategyApplied: boolean;
}
