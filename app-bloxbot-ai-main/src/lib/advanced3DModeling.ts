import {
  DEFAULT_LIBRARY_INDEX,
  type LibraryAssetEntry,
  SmartAssetLibrary,
} from "../../electron/visual-engine/library/SmartAssetLibrary";
import { generateControlledVariations } from "../../electron/visual-engine/planner/RealisticEnvironmentRules";
import {
  detectPromptCategory,
  enhanceVisualPrompt,
  type PromptTemplateCategory,
} from "../../electron/visual-engine/planner/VisualPromptIntelligence";
import { type ReferenceInputShape, readReferenceInputShape } from "./referenceImageSchema";
import {
  alignBoundsToGround,
  type Bounds3,
  boundsFromCenterSize,
  boundsOverlap,
  boundsSize,
  type Transform3,
  type Vector3,
  validateAttachment,
} from "./spatialReasoning";

export const MODELING_STRATEGIES = [
  "existing_asset_reuse",
  "roblox_mesh_generation",
  "roblox_scene_generation",
  "procedural_modeling",
  "blender_modeling",
  "modular_asset_assembly",
  "simple_roblox_geometry",
] as const;

export type ModelingStrategy = (typeof MODELING_STRATEGIES)[number];
export type ModelCategory =
  | "building"
  | "vehicle"
  | "furniture"
  | "vegetation"
  | "character"
  | "environment"
  | "modular_component"
  | "technical_part"
  | "surface_material"
  | "prop";
export type GeometryQuality = "performance" | "balanced" | "high";
export type AssetReusePreference = "prefer" | "balanced" | "avoid";

export interface ModelToolCapability {
  name: string;
  inputSchema?: unknown;
}

export interface ModelingPreferences {
  strategy: "auto" | ModelingStrategy;
  assetReuse: AssetReusePreference;
  geometryQuality: GeometryQuality;
  detailLevel: "low" | "balanced" | "high";
  iterationLimit: number;
  referenceImageUsage: boolean;
}

export interface ModelPlanningRequest {
  name: string;
  prompt: string;
  category?: ModelCategory | "auto";
  dimensions?: Vector3;
  style?: string;
  seed?: number;
  preferences?: Partial<ModelingPreferences>;
  tools: readonly ModelToolCapability[];
  libraryEntries?: readonly LibraryAssetEntry[];
}

export interface ModelAnalysis {
  category: ModelCategory;
  appearance: string;
  architecturalStyle: string;
  complexity: "simple" | "moderate" | "complex";
  dimensionsStuds: Vector3;
  dimensionSource: "user" | "estimated";
  topology: string;
  movingComponents: string[];
  requiresRigging: boolean;
  separateMeshComponents: boolean;
  modularConstruction: boolean;
  blenderSuitable: boolean;
  robloxNativeSufficient: boolean;
  existingAssetPreferred: boolean;
  performanceProfile: GeometryQuality;
  robloxCompatibility: string[];
}

export interface ModelingStrategyCandidate {
  strategy: ModelingStrategy;
  available: boolean;
  score: number;
  tools: string[];
  assetIds?: string[];
  qualityScore: number;
  reliabilityScore: number;
  licenseScore: number;
  resourceEfficiencyScore: number;
  robloxCompatibilityScore: number;
  stepEfficiencyScore: number;
  licenseConfidence: "verified_local_only" | "must_verify_source" | "not_applicable";
  resourceCost: "low" | "moderate" | "high";
  rationale: string;
}

export interface MeshComponentPlan {
  id: string;
  name: string;
  purpose: string;
  dimensionsStuds: Vector3;
  localPosition: Vector3;
  pivot: Vector3;
  materialKeys: string[];
  parentId: string | null;
  attachmentPoints: string[];
  separateMesh: boolean;
  collisionRole: "visible" | "collision" | "both";
  instancePositions?: Vector3[];
  variation?: { rotationYDegrees: number; scale: Vector3 };
}

export interface MaterialAssignmentPlan {
  key: string;
  appearance: string;
  targetComponents: string[];
  robloxMaterialRoute: "material_generation" | "surface_appearance" | "built_in_material";
  requiresTexture: boolean;
}

export interface TexturePlan {
  required: boolean;
  maps: Array<"color" | "normal" | "roughness" | "metalness">;
  requiresUV: boolean;
  availableGenerationTools: string[];
  referenceImageInput: ReferenceInputShape | null;
}

export interface UVSpecification {
  required: boolean;
  method: string;
  texelDensity: "consistent_per_asset";
  seams: string;
  verified: false;
}

export interface SpatialPlacementPlan {
  localBounds: Bounds3;
  groundAlignedTransform: Transform3;
  pivot: Vector3;
  placementsUseComponentBounds: true;
  actualGeometryObserved: false;
}

export interface ModelingTask {
  id: string;
  title: string;
  purpose: string;
  dependencies: string[];
  toolCandidates: string[];
  resource: "planning" | "asset_search" | "blender" | "studio";
  approvalRequired: boolean;
  condition: string;
  status: "planned" | "blocked" | "conditional";
}

export interface ModelAssemblyPlan {
  components: MeshComponentPlan[];
  dependencyGraph: {
    valid: boolean;
    order: string[];
    batches: string[][];
    concurrencyLimit: 1;
  };
  tasks: ModelingTask[];
  initialReadiness: {
    readyTaskIds: string[];
    waitingTaskIds: string[];
    blockedTaskIds: string[];
    failedTaskIds: string[];
  };
  blockedSteps: string[];
  maximumRefinementIterations: number;
}

export interface ModelValidationReport {
  status: "not_inspected" | "needs_refinement" | "passed";
  actualGeometryInspected: false;
  checks: Array<{
    id: string;
    status: "not_inspected" | "planned" | "blocked";
    requirement: string;
  }>;
  note: string;
}

export interface ObservedModelGeometry {
  expectedDimensions: Vector3;
  observedBounds: Bounds3;
  expectedPivot?: Vector3;
  observedPivot?: Vector3;
  componentBounds?: Array<{ id: string; bounds: Bounds3 }>;
  collisionChecks?: Array<{
    componentId: string;
    expected: { canCollide: boolean; canTouch: boolean; canQuery: boolean };
    observed: { canCollide: boolean; canTouch: boolean; canQuery: boolean };
  }>;
  expectedHierarchy?: string[];
  observedHierarchy?: string[];
  attachmentChecks?: Array<{
    parentId: string;
    childId: string;
    maximumDistance: number;
  }>;
  forbiddenOverlaps?: Array<{ firstId: string; secondId: string }>;
  expectedGroundY?: number;
  triangleCount?: number;
  triangleBudget?: number;
  expectedMaterials?: string[];
  observedMaterials?: string[];
  toleranceStuds?: number;
}

export interface ObservedModelGeometryValidation {
  status: "passed" | "needs_refinement" | "incomplete";
  productionReadiness: "blocked_visual_review";
  measuredDimensions: Vector3;
  checks: Array<{
    id: string;
    status: "passed" | "failed" | "unavailable";
    message: string;
  }>;
  triangleBudgetWarning: string | null;
  visualInspection: "not_performed";
  visualInspectionRequired: true;
  evidenceCaveat: string;
}

export interface Advanced3DModelPlan {
  planningOnly: true;
  executionStarted: false;
  model: ModelAnalysis;
  strategyCandidates: ModelingStrategyCandidate[];
  selectedStrategy: ModelingStrategy | null;
  selectedTools: string[];
  geometryPlan: { topologyStrategy: string; componentIds: string[] };
  visualRequirements: {
    promptCategory: PromptTemplateCategory;
    enhancedPrompt: string;
    styleKeywords: string[];
    materialKeywords: string[];
    negativePrompt: string;
    recommendedTriangleBudget: number;
    recommendedCollisionFidelity: "Box" | "Hull" | "PreciseConvexDecomposition" | "Default";
    note: string;
  };
  materials: MaterialAssignmentPlan[];
  textures: TexturePlan;
  referenceImageUsage: {
    enabled: boolean;
    supportedInput: ReferenceInputShape | null;
    note: string;
  };
  uv: UVSpecification;
  spatialPlacement: SpatialPlacementPlan;
  assembly: ModelAssemblyPlan;
  validation: ModelValidationReport;
  assetSearch: {
    performed: false;
    localMatches: Array<{ id: string; name: string; licenseType: string; fileFormat: string }>;
    searchToolAvailable: boolean;
    licenseMustBeReviewedBeforeUse: true;
  };
  capabilities: {
    availableToolNames: string[];
    referenceImageSupport: ReferenceInputShape | null;
    blenderModelingTool: string | null;
    robloxImportTool: string | null;
  };
  limitations: string[];
}

const DEFAULT_PREFERENCES: ModelingPreferences = {
  strategy: "auto",
  assetReuse: "prefer",
  geometryQuality: "balanced",
  detailLevel: "balanced",
  iterationLimit: 2,
  referenceImageUsage: true,
};

const MAX_ITERATIONS = 3;
const MAX_COMPONENTS = 32;

function inferCategory(prompt: string): ModelCategory {
  const value = prompt.toLowerCase();
  if (/\b(building|house|apartment|shop|store|facade|tower|warehouse|factory)\b/.test(value))
    return "building";
  if (/\b(vehicle|car|truck|bus|train|aircraft|boat)\b/.test(value)) return "vehicle";
  if (/\b(furniture|chair|table|desk|sofa|bed|cabinet)\b/.test(value)) return "furniture";
  if (/\b(tree|plant|vegetation|bush|flower|foliage)\b/.test(value)) return "vegetation";
  if (/\b(character|npc|avatar|humanoid|creature)\b/.test(value)) return "character";
  if (/\b(environment|map|scene|city|forest|island|terrain|street)\b/.test(value))
    return "environment";
  if (/\b(modular|wall section|stair|fence section|road segment)\b/.test(value))
    return "modular_component";
  if (/\b(collision|hitbox|trigger|spawn|anchor|blockout)\b/.test(value)) return "technical_part";
  if (/\b(material|texture|surface appearance)\b/.test(value)) return "surface_material";
  return "prop";
}

function promptTemplateCategory(category: ModelCategory, prompt: string): PromptTemplateCategory {
  if (category === "vehicle") return "vehicles";
  if (category === "vegetation") return "nature";
  if (category === "furniture") return "interiors";
  if (category === "character") return "character_environments";
  if (category === "environment") {
    return detectPromptCategory(prompt) === "nature" ? "nature" : "urban";
  }
  if (category === "building") {
    const detected = detectPromptCategory(prompt);
    return detected === "industrial"
      ? "industrial"
      : detected === "interiors"
        ? "interiors"
        : "architecture";
  }
  if (category === "prop" || category === "technical_part") return "props";
  return "architecture";
}

function inferComplexity(category: ModelCategory, prompt: string): ModelAnalysis["complexity"] {
  const detailWords =
    /\b(detailed|ornate|realistic|complex|custom|high fidelity|mechanical)\b/i.test(prompt);
  if (["building", "vehicle", "character", "environment"].includes(category) || detailWords)
    return "complex";
  if (["furniture", "vegetation", "modular_component"].includes(category)) return "moderate";
  return "simple";
}

function defaultDimensions(category: ModelCategory): Vector3 {
  switch (category) {
    case "building":
      return [48, 48, 40];
    case "vehicle":
      return [12, 8, 24];
    case "furniture":
      return [6, 5, 6];
    case "vegetation":
      return [8, 18, 8];
    case "character":
      return [5, 10, 3];
    case "environment":
      return [128, 48, 128];
    case "modular_component":
      return [16, 12, 2];
    case "technical_part":
      return [4, 4, 4];
    case "surface_material":
      return [4, 0.1, 4];
    case "prop":
      return [6, 6, 6];
  }
}

function validDimensions(value: Vector3 | undefined): value is Vector3 {
  return (
    value !== undefined &&
    value.length === 3 &&
    value.every((dimension) => Number.isFinite(dimension) && dimension > 0 && dimension <= 2048)
  );
}

function normalizePreferences(
  input: Partial<ModelingPreferences> | undefined,
): ModelingPreferences {
  const iterationLimit =
    input?.iterationLimit === undefined
      ? DEFAULT_PREFERENCES.iterationLimit
      : Math.max(0, Math.min(MAX_ITERATIONS, Math.floor(input.iterationLimit)));
  return {
    strategy:
      input?.strategy && (input.strategy === "auto" || MODELING_STRATEGIES.includes(input.strategy))
        ? input.strategy
        : DEFAULT_PREFERENCES.strategy,
    assetReuse: input?.assetReuse ?? DEFAULT_PREFERENCES.assetReuse,
    geometryQuality: input?.geometryQuality ?? DEFAULT_PREFERENCES.geometryQuality,
    detailLevel: input?.detailLevel ?? DEFAULT_PREFERENCES.detailLevel,
    iterationLimit,
    referenceImageUsage: input?.referenceImageUsage ?? DEFAULT_PREFERENCES.referenceImageUsage,
  };
}

function findTool(
  tools: readonly ModelToolCapability[],
  name: string,
): ModelToolCapability | undefined {
  return tools.find((tool) => tool.name === name);
}

function blenderModelingTool(tools: readonly ModelToolCapability[]): string | null {
  return (
    tools.find((tool) => /(?:^|__)execute_blender_code$/.test(tool.name))?.name ??
    tools.find((tool) =>
      /(?:^|__)(?:create_mesh|create_primitive|mesh_extrude|model_object)$/.test(tool.name),
    )?.name ??
    null
  );
}

function importTool(tools: readonly ModelToolCapability[]): string | null {
  return (
    tools.find((tool) => /^(?:insert_asset|import_mesh|import_model)$/.test(tool.name))?.name ??
    null
  );
}

function scoreCandidate(
  strategy: ModelingStrategy,
  available: boolean,
  tools: string[],
  baseScore: number,
  qualityScore: number,
  reliabilityScore: number,
  rationale: string,
  category: ModelCategory,
  complexity: ModelAnalysis["complexity"],
  preferences: ModelingPreferences,
  licenseConfidence: ModelingStrategyCandidate["licenseConfidence"],
  resourceCost: ModelingStrategyCandidate["resourceCost"],
  assetIds: string[] = [],
): ModelingStrategyCandidate {
  const licenseScore =
    licenseConfidence === "verified_local_only"
      ? 100
      : licenseConfidence === "must_verify_source"
        ? 45
        : 85;
  const resourceEfficiencyScore =
    resourceCost === "low" ? 92 : resourceCost === "moderate" ? 68 : 40;
  const robloxCompatibilityScore =
    strategy === "simple_roblox_geometry"
      ? 98
      : strategy === "blender_modeling"
        ? 64
        : strategy === "existing_asset_reuse"
          ? 78
          : strategy === "modular_asset_assembly"
            ? 82
            : 88;
  const stepEfficiencyScore =
    strategy === "simple_roblox_geometry"
      ? 92
      : strategy === "existing_asset_reuse"
        ? 82
        : strategy === "roblox_mesh_generation"
          ? 80
          : strategy === "roblox_scene_generation"
            ? 75
            : strategy === "procedural_modeling"
              ? 78
              : strategy === "blender_modeling"
                ? 55
                : 50;
  let score = available
    ? baseScore * 0.1 +
      qualityScore * 0.28 +
      reliabilityScore * 0.18 +
      licenseScore * 0.1 +
      resourceEfficiencyScore * 0.12 +
      robloxCompatibilityScore * 0.14 +
      stepEfficiencyScore * 0.08
    : 0;
  if (preferences.assetReuse === "prefer" && strategy === "existing_asset_reuse") score += 12;
  if (preferences.assetReuse === "prefer" && strategy === "modular_asset_assembly") score += 7;
  if (preferences.assetReuse === "avoid" && strategy === "existing_asset_reuse") score -= 15;
  if (preferences.strategy === strategy) score += 18;
  if (preferences.geometryQuality === "high" && strategy === "blender_modeling") score += 8;
  if (preferences.geometryQuality === "performance" && resourceCost === "high") score -= 12;
  if (strategy === "simple_roblox_geometry" && category === "technical_part") score += 16;
  if (
    strategy === "modular_asset_assembly" &&
    ["building", "vehicle", "environment"].includes(category)
  )
    score += 8;
  if (complexity === "complex" && strategy === "simple_roblox_geometry") score -= 80;
  if (category === "environment" && strategy === "roblox_scene_generation") score += 9;
  return {
    strategy,
    available,
    score: Math.max(0, Math.min(100, score)),
    tools,
    ...(assetIds.length > 0 ? { assetIds } : {}),
    qualityScore,
    reliabilityScore,
    licenseScore,
    resourceEfficiencyScore,
    robloxCompatibilityScore,
    stepEfficiencyScore,
    licenseConfidence,
    resourceCost,
    rationale,
  };
}

function buildCandidates(
  category: ModelCategory,
  complexity: ModelAnalysis["complexity"],
  tools: readonly ModelToolCapability[],
  localMatches: readonly LibraryAssetEntry[],
  preferences: ModelingPreferences,
): ModelingStrategyCandidate[] {
  const names = new Set(tools.map((tool) => tool.name));
  const search = names.has("search_asset") ? ["search_asset"] : [];
  const mesh = names.has("generate_mesh") ? ["generate_mesh"] : [];
  const scene = names.has("generate_scene") ? ["generate_scene"] : [];
  const procedural = names.has("generate_procedural_model") ? ["generate_procedural_model"] : [];
  const blender = blenderModelingTool(tools);
  const localBlender = names.has("bloxbot_generate_blender_asset")
    ? ["bloxbot_generate_blender_asset"]
    : [];
  const geometryTools = [...mesh, ...procedural, ...(blender ? [blender] : []), ...localBlender];
  const simplePartAppropriate = category === "technical_part";
  const localAssetIds = localMatches.map((entry) => entry.id);

  return [
    scoreCandidate(
      "existing_asset_reuse",
      localMatches.length > 0 || search.length > 0,
      localAssetIds.length > 0 ? [] : search,
      localMatches.length > 0 ? 94 : 70,
      localMatches.length > 0 ? 90 : 74,
      localMatches.length > 0 ? 88 : 62,
      localMatches.length > 0
        ? "A checksum-verified local asset matches this request; inspect its provenance and compatibility before reuse."
        : search.length > 0
          ? "Search live catalog results first; no result is assumed until Studio returns and the asset is inspected."
          : "No verified local match or live asset-search tool is available.",
      category,
      complexity,
      preferences,
      localMatches.length > 0 ? "verified_local_only" : "must_verify_source",
      "low",
      localAssetIds,
    ),
    scoreCandidate(
      "roblox_mesh_generation",
      mesh.length > 0,
      mesh,
      76,
      78,
      72,
      mesh.length > 0
        ? "Studio advertises mesh generation; use it for a bounded custom object and inspect its actual geometry and material output."
        : "generate_mesh is not advertised by the selected Studio.",
      category,
      complexity,
      preferences,
      "not_applicable",
      "moderate",
    ),
    scoreCandidate(
      "roblox_scene_generation",
      scene.length > 0,
      scene,
      78,
      76,
      70,
      scene.length > 0
        ? "Studio advertises scene generation; use it only when the request is naturally a scene or coordinated collection."
        : "generate_scene is not advertised by the selected Studio.",
      category,
      complexity,
      preferences,
      "not_applicable",
      "moderate",
    ),
    scoreCandidate(
      "procedural_modeling",
      procedural.length > 0,
      procedural,
      category === "modular_component" || category === "building" ? 82 : 64,
      72,
      75,
      procedural.length > 0
        ? "A parameter-driven generator is available; constrain it to repeatable structural modules rather than defaulting to unrelated Parts."
        : "generate_procedural_model is not advertised by the selected Studio.",
      category,
      complexity,
      preferences,
      "not_applicable",
      "low",
    ),
    scoreCandidate(
      "blender_modeling",
      blender !== null || localBlender.length > 0,
      blender ? [blender] : localBlender,
      blender ? 86 : localBlender.length > 0 ? 68 : 0,
      blender ? 90 : 68,
      blender ? 72 : 78,
      blender
        ? "A live Blender modeling tool was discovered. Use its advertised schema only; export/import remains blocked unless an actual compatible route exists."
        : localBlender.length > 0
          ? "The bounded local Blender asset-task workflow is available for supported templates; it does not itself import into Studio."
          : "No live Blender modeling tool or local Blender asset-task tool is available.",
      category,
      complexity,
      preferences,
      "not_applicable",
      blender ? "high" : "moderate",
    ),
    scoreCandidate(
      "modular_asset_assembly",
      search.length > 0 && geometryTools.length > 0,
      [...search, ...geometryTools],
      97,
      88,
      65,
      search.length > 0 && geometryTools.length > 0
        ? "Combine reviewed reusable assets with generated missing components; preserve component boundaries and verify placement before assembly."
        : "A multi-source assembly requires both live search and at least one discovered geometry-generation route.",
      category,
      complexity,
      preferences,
      "must_verify_source",
      "moderate",
    ),
    scoreCandidate(
      "simple_roblox_geometry",
      simplePartAppropriate && names.has("execute_luau"),
      simplePartAppropriate && names.has("execute_luau") ? ["execute_luau"] : [],
      simplePartAppropriate ? 96 : 0,
      40,
      90,
      simplePartAppropriate
        ? "This is a technical collision/trigger/anchor object; native Roblox geometry is appropriate."
        : "Native Parts are not a suitable substitute for the requested visual model.",
      category,
      complexity,
      preferences,
      "not_applicable",
      "low",
    ),
  ].sort((left, right) => right.score - left.score || left.strategy.localeCompare(right.strategy));
}

function materialPlan(
  category: ModelCategory,
  prompt: string,
  tools: readonly ModelToolCapability[],
): MaterialAssignmentPlan[] {
  const names = new Set(tools.map((tool) => tool.name));
  const materialGenerator = names.has("generate_material");
  const requested = Array.from(
    new Set(
      prompt.match(
        /\b(brick|concrete|plaster|wood|metal|glass|fabric|rubber|stone|asphalt|foliage)\b/gi,
      ) ?? [],
    ),
  );
  const presets: Record<ModelCategory, Array<[string, string, string]>> = {
    building: [
      ["foundation", "foundation", "concrete"],
      ["exterior_finish", "body", "painted masonry"],
      ["glass", "windows", "glass"],
      ["trim", "windows", "metal or stone trim"],
      ["door", "entrance", "painted wood or metal"],
      ["roof_finish", "roof", "roofing material"],
    ],
    vehicle: [
      ["paint", "body", "automotive paint"],
      ["glass", "glass", "tinted glazing"],
      ["rubber", "wheels", "rubber"],
      ["metal", "chassis", "metal"],
    ],
    furniture: [
      ["wood", "body", "finished wood"],
      ["fabric", "body", "upholstery fabric"],
      ["metal", "legs", "metal"],
    ],
    vegetation: [
      ["bark", "body", "textured bark"],
      ["foliage", "canopy", "varied foliage"],
    ],
    character: [
      ["skin", "body", "character-compatible skin material"],
      ["fabric", "body", "clothing fabric"],
      ["hair", "body", "hair material"],
    ],
    environment: [
      ["terrain", "body", "terrain surface"],
      ["road_surface", "detail", "asphalt or path material"],
      ["structural_finish", "detail", "weather-appropriate structure finish"],
    ],
    modular_component: [
      ["structural_finish", "body", "structural finish"],
      ["trim", "detail", "durable trim"],
    ],
    technical_part: [["collision_material", "body", "invisible or neutral collision material"]],
    surface_material: [["requested_surface", "body", requested[0] ?? "requested surface material"]],
    prop: [
      ["primary_finish", "body", requested[0] ?? "primary surface finish"],
      ["detail_finish", "detail", requested[1] ?? "contrasting detail finish"],
    ],
  };
  return presets[category].map(([key, target, defaultAppearance]) => ({
    key,
    appearance:
      requested.find((value) =>
        key === "exterior_finish"
          ? /brick|concrete|plaster|stone|wood/i.test(value)
          : key === "roof_finish"
            ? /metal|stone/i.test(value)
            : value.toLowerCase() === key,
      ) ?? defaultAppearance,
    targetComponents: [target],
    robloxMaterialRoute: materialGenerator
      ? "material_generation"
      : category === "surface_material"
        ? "surface_appearance"
        : "built_in_material",
    requiresTexture:
      category === "surface_material" || /\b(pbr|textured|photorealistic)\b/i.test(prompt),
  }));
}

function makeComponents(
  category: ModelCategory,
  size: Vector3,
  prompt: string,
  seed: number,
): MeshComponentPlan[] {
  const [width, height, depth] = size;
  const buildingStories = Math.max(1, Math.min(8, Math.floor(height / 12)));
  const windowsPerStory = Math.max(1, Math.min(8, Math.floor(width / 8)));
  const windowPositions: Vector3[] = [];
  for (let story = 0; story < buildingStories; story++) {
    const y = height * (0.25 + (story / buildingStories) * 0.62);
    for (let column = 0; column < windowsPerStory; column++) {
      const x = -width * 0.34 + (column / Math.max(1, windowsPerStory - 1)) * width * 0.68;
      windowPositions.push([x, y, depth / 2]);
      windowPositions.push([x, y, -depth / 2]);
    }
  }
  const wheelPositions: Vector3[] = [
    [-width * 0.42, height * 0.22, -depth * 0.31],
    [width * 0.42, height * 0.22, -depth * 0.31],
    [-width * 0.42, height * 0.22, depth * 0.31],
    [width * 0.42, height * 0.22, depth * 0.31],
  ];
  const legPositions: Vector3[] = [
    [-width * 0.4, height * 0.36, -depth * 0.4],
    [width * 0.4, height * 0.36, -depth * 0.4],
    [-width * 0.4, height * 0.36, depth * 0.4],
    [width * 0.4, height * 0.36, depth * 0.4],
  ];
  let components: MeshComponentPlan[];
  if (category === "building") {
    const foundationHeight = Math.min(height * 0.2, Math.max(0.1, height * 0.04));
    const roofHeight = Math.min(height * 0.3, Math.max(0.1, height * 0.12));
    const bodyHeight = Math.max(height - foundationHeight - roofHeight, height * 0.5);
    components = [
      {
        id: "foundation",
        name: "Foundation",
        purpose: "Ground-contact structural base",
        dimensionsStuds: [width, foundationHeight, depth],
        localPosition: [0, foundationHeight / 2, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["foundation"],
        parentId: "root",
        attachmentPoints: ["structure-bottom"],
        separateMesh: true,
        collisionRole: "both",
      },
      {
        id: "body",
        name: "Structural body",
        purpose: "Primary structural mass",
        dimensionsStuds: [width, bodyHeight, depth],
        localPosition: [0, foundationHeight + bodyHeight / 2, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["exterior_finish"],
        parentId: "root",
        attachmentPoints: ["facade-front", "facade-rear", "roof-base"],
        separateMesh: true,
        collisionRole: "both",
      },
      {
        id: "windows",
        name: "Window assemblies",
        purpose: "Repeated aligned openings and frames",
        dimensionsStuds: [
          Math.min(3, width / 10),
          Math.min(4, height / (buildingStories * 3)),
          0.25,
        ],
        localPosition: windowPositions[0] ?? [0, height * 0.5, depth / 2],
        pivot: [0.5, 0.5, 0],
        materialKeys: ["glass", "trim"],
        parentId: "body",
        attachmentPoints: ["facade-grid"],
        separateMesh: true,
        collisionRole: "visible",
        instancePositions: windowPositions,
      },
      {
        id: "entrance",
        name: "Entrance assembly",
        purpose: "Door, frame, and threshold",
        dimensionsStuds: [width * 0.18, height * 0.28, 0.4],
        localPosition: [0, height * 0.14, depth / 2],
        pivot: [0.5, 0, 0],
        materialKeys: ["door", "trim"],
        parentId: "body",
        attachmentPoints: ["front-ground"],
        separateMesh: true,
        collisionRole: "visible",
      },
      {
        id: "roof",
        name: "Roof",
        purpose: "Weather-protective roof form",
        dimensionsStuds: [width * 1.04, roofHeight, depth * 1.04],
        localPosition: [0, height - roofHeight / 2, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["roof_finish"],
        parentId: "body",
        attachmentPoints: ["roof-base"],
        separateMesh: true,
        collisionRole: "both",
      },
    ];
  } else if (category === "vehicle") {
    components = [
      {
        id: "body",
        name: "Body shell",
        purpose: "Main exterior shell",
        dimensionsStuds: [width * 0.86, height * 0.5, depth * 0.86],
        localPosition: [0, height * 0.48, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["paint"],
        parentId: "root",
        attachmentPoints: ["chassis", "wheel-arches"],
        separateMesh: true,
        collisionRole: "visible",
      },
      {
        id: "chassis",
        name: "Chassis",
        purpose: "Physics and structural base",
        dimensionsStuds: [width * 0.78, height * 0.18, depth * 0.8],
        localPosition: [0, height * 0.25, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["metal"],
        parentId: "root",
        attachmentPoints: ["wheel-pivots"],
        separateMesh: true,
        collisionRole: "collision",
      },
      {
        id: "wheels",
        name: "Wheel assemblies",
        purpose: "Four independently pivoted wheels",
        dimensionsStuds: [width * 0.16, height * 0.38, height * 0.38],
        localPosition: wheelPositions[0] ?? [0, 0, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["rubber", "metal"],
        parentId: "chassis",
        attachmentPoints: ["wheel-pivots"],
        separateMesh: true,
        collisionRole: "both",
        instancePositions: wheelPositions,
      },
      {
        id: "glass",
        name: "Glazing",
        purpose: "Separate transparent windows",
        dimensionsStuds: [width * 0.62, height * 0.26, depth * 0.4],
        localPosition: [0, height * 0.72, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["glass"],
        parentId: "body",
        attachmentPoints: ["window-frame"],
        separateMesh: true,
        collisionRole: "visible",
      },
    ];
  } else if (category === "furniture") {
    const leg = Math.max(0.35, Math.min(width, depth) * 0.08);
    components = [
      {
        id: "body",
        name: "Main body",
        purpose: "Primary furniture form",
        dimensionsStuds: [width, height * 0.2, depth],
        localPosition: [0, height * 0.75, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["wood", "fabric"],
        parentId: "root",
        attachmentPoints: ["leg-mounts"],
        separateMesh: true,
        collisionRole: "both",
      },
      {
        id: "legs",
        name: "Legs and supports",
        purpose: "Floor-contact supports",
        dimensionsStuds: [leg, height * 0.72, leg],
        localPosition: legPositions[0] ?? [0, 0, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["wood", "metal"],
        parentId: "body",
        attachmentPoints: ["leg-mounts", "floor-contact"],
        separateMesh: true,
        collisionRole: "both",
        instancePositions: legPositions,
      },
    ];
  } else if (category === "vegetation") {
    const variations = generateControlledVariations(3, Math.max(width, depth), seed);
    components = [
      {
        id: "body",
        name: "Trunk",
        purpose: "Tapered central support",
        dimensionsStuds: [width * 0.2, height * 0.58, depth * 0.2],
        localPosition: [0, height * 0.29, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["bark"],
        parentId: "root",
        attachmentPoints: ["canopy-base"],
        separateMesh: true,
        collisionRole: "both",
      },
      {
        id: "canopy",
        name: "Foliage canopy",
        purpose: "Silhouette-defining foliage mass",
        dimensionsStuds: [width, height * 0.66, depth],
        localPosition: [0, height * 0.68, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["foliage"],
        parentId: "root",
        attachmentPoints: ["canopy-base"],
        separateMesh: true,
        collisionRole: "visible",
        variation: {
          rotationYDegrees: variations[0].rotationYDegrees,
          scale: variations[0].scaleMultiplier,
        },
      },
    ];
  } else if (category === "character") {
    components = [
      {
        id: "body",
        name: "Character visual",
        purpose: "Visual mesh separate from skeleton",
        dimensionsStuds: size,
        localPosition: [0, height / 2, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["skin", "fabric"],
        parentId: "root",
        attachmentPoints: ["rig-root", "accessory-points"],
        separateMesh: true,
        collisionRole: "visible",
      },
      {
        id: "rig",
        name: "Rig and collision",
        purpose: "Roblox-compatible skeleton and collision volumes",
        dimensionsStuds: [width * 0.55, height * 0.9, depth * 0.55],
        localPosition: [0, height / 2, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: [],
        parentId: "root",
        attachmentPoints: ["rig-root", "accessory-points"],
        separateMesh: false,
        collisionRole: "collision",
      },
      {
        id: "hair",
        name: "Hair or head accessory",
        purpose: "Separate accessory attached to the observed head attachment",
        dimensionsStuds: [width * 0.5, height * 0.14, depth * 0.5],
        localPosition: [0, height * 0.91, 0],
        pivot: [0.5, 0.5, 0.5],
        materialKeys: ["hair"],
        parentId: "body",
        attachmentPoints: ["head-attachment"],
        separateMesh: true,
        collisionRole: "visible",
      },
    ];
  } else if (category === "environment") {
    components = [
      {
        id: "body",
        name: "Environment blockout",
        purpose: "Bounded section footprint and terrain guide",
        dimensionsStuds: size,
        localPosition: [0, height / 2, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["terrain"],
        parentId: "root",
        attachmentPoints: ["section-grid"],
        separateMesh: false,
        collisionRole: "collision",
      },
      {
        id: "detail",
        name: "Environment modules",
        purpose: "Road, structure, and landmark modules",
        dimensionsStuds: [width * 0.5, height * 0.4, depth * 0.5],
        localPosition: [0, height * 0.2, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["road_surface", "structural_finish"],
        parentId: "body",
        attachmentPoints: ["section-grid"],
        separateMesh: true,
        collisionRole: "visible",
      },
    ];
  } else {
    components = [
      {
        id: "body",
        name: "Primary geometry",
        purpose:
          category === "technical_part"
            ? "Functional collision or trigger volume"
            : "Primary visual silhouette",
        dimensionsStuds: size,
        localPosition: [0, height / 2, 0],
        pivot: [0.5, 0, 0.5],
        materialKeys: ["primary_finish"],
        parentId: "root",
        attachmentPoints: ["origin"],
        separateMesh: category !== "technical_part",
        collisionRole: category === "technical_part" ? "collision" : "both",
      },
      ...(category === "modular_component"
        ? [
            {
              id: "detail",
              name: "Repeatable detail",
              purpose: "Reusable attachment or edge detail",
              dimensionsStuds: [width * 0.12, height, depth * 1.02] as Vector3,
              localPosition: [width / 2, height / 2, 0] as Vector3,
              pivot: [0.5, 0.5, 0.5] as Vector3,
              materialKeys: ["trim"],
              parentId: "body",
              attachmentPoints: ["module-edge"],
              separateMesh: true,
              collisionRole: "visible" as const,
            },
          ]
        : []),
    ];
  }
  if (/\b(door|wheel|hinge|moving|animated)\b/i.test(prompt)) {
    const moving = components.find(
      (component) => component.id === "wheels" || component.id === "body",
    );
    if (moving) moving.attachmentPoints.push("motion-pivot");
  }
  return components.slice(0, MAX_COMPONENTS);
}

function taskGraph(
  selectedCandidate: ModelingStrategyCandidate | null,
  tools: readonly ModelToolCapability[],
  iterationLimit: number,
): ModelAssemblyPlan {
  const names = new Set(tools.map((tool) => tool.name));
  const modelingTool = selectedCandidate?.tools ?? [];
  const localAssetChosen =
    selectedCandidate?.strategy === "existing_asset_reuse" &&
    (selectedCandidate.assetIds?.length ?? 0) > 0;
  const reusesAssets =
    selectedCandidate?.strategy === "existing_asset_reuse" ||
    selectedCandidate?.strategy === "modular_asset_assembly";
  const assetSearchStatus =
    names.has("search_asset") || localAssetChosen
      ? "conditional"
      : reusesAssets
        ? "blocked"
        : "planned";
  const localBlender = names.has("bloxbot_generate_blender_asset");
  const canImport = importTool(tools) !== null;
  const importDependencies = reusesAssets ? ["assembly", "asset-script-review"] : ["assembly"];
  const tasks: ModelingTask[] = [
    {
      id: "analyze",
      title: "Analyze request and constraints",
      purpose: "Lock the model specification before geometry work.",
      dependencies: [],
      toolCandidates: [],
      resource: "planning",
      approvalRequired: false,
      condition: "always",
      status: "planned",
    },
    {
      id: "asset-search",
      title: "Search reusable assets",
      purpose: "Find suitable existing models before recreating geometry.",
      dependencies: ["analyze"],
      toolCandidates: names.has("search_asset") ? ["search_asset"] : [],
      resource: names.has("search_asset") ? "asset_search" : "planning",
      approvalRequired: false,
      condition: localAssetChosen
        ? "verify the indexed local asset; no live search result is assumed"
        : names.has("search_asset")
          ? "when search_asset is advertised"
          : "skip when the selected route does not reuse assets",
      status: assetSearchStatus,
    },
    {
      id: "model-geometry",
      title: "Create or select geometry",
      purpose:
        "Use the selected route for missing geometry; do not substitute unrelated primitive Parts.",
      dependencies: ["asset-search"],
      toolCandidates: modelingTool,
      resource:
        selectedCandidate?.strategy === "blender_modeling" ||
        modelingTool.some((name) => name.startsWith("bloxbot_blender__")) ||
        modelingTool.includes("bloxbot_generate_blender_asset")
          ? "blender"
          : "studio",
      approvalRequired: true,
      condition: localAssetChosen
        ? "verify the local asset binary, license, dimensions, and compatibility before reuse"
        : "only after asset review and capability confirmation",
      status: modelingTool.length > 0 || localAssetChosen ? "conditional" : "blocked",
    },
    {
      id: "uv-materials",
      title: "Prepare UVs and materials",
      purpose:
        "UV unwrap custom meshes, assign material slots, and use only supported texture/material workflows.",
      dependencies: ["model-geometry"],
      toolCandidates: ["generate_material", "generate_texture"].filter((name) => names.has(name)),
      resource: "blender",
      approvalRequired: false,
      condition: "UV only for custom mesh; generate materials/textures only if advertised",
      status: modelingTool.length > 0 || localAssetChosen ? "conditional" : "blocked",
    },
    {
      id: "assembly",
      title: "Assemble component hierarchy",
      purpose: "Attach logical modules using measured dimensions, pivots, and bounding boxes.",
      dependencies: ["model-geometry", "uv-materials"],
      toolCandidates: [],
      resource: "planning",
      approvalRequired: false,
      condition: "when more than one component is selected",
      status: "planned",
    },
    {
      id: "asset-script-review",
      title: "Review reused asset scripts",
      purpose:
        "Inspect actual script sources from live asset inspection before inserting reused catalog assets; never treat a heuristic scan as certification.",
      dependencies: ["asset-search"],
      toolCandidates: ["bloxbot_inspect_asset_scripts"],
      resource: "studio",
      approvalRequired: false,
      condition: reusesAssets
        ? "for reused assets, inspect all actual script sources and manually review findings before import"
        : "only when an existing asset is selected for reuse",
      status: reusesAssets ? "conditional" : "planned",
    },
    {
      id: "roblox-import",
      title: "Prepare Roblox integration",
      purpose: "Configure hierarchy, collision, scale, and import without publishing.",
      dependencies: importDependencies,
      toolCandidates: canImport ? [importTool(tools) as string] : [],
      resource: "studio",
      approvalRequired: true,
      condition: reusesAssets
        ? "requires a discovered compatible import route and completed asset script review"
        : localBlender
          ? "local Blender output requires a supported import tool; manual file import is not automatic"
          : "requires a discovered compatible import/insert route",
      status: canImport ? "conditional" : "blocked",
    },
    {
      id: "spatial-validation",
      title: "Validate spatial relationships",
      purpose: "Compare actual component bounds, attachments, ground contact, and overlap.",
      dependencies: ["roblox-import"],
      toolCandidates: [
        "inspect_instance",
        "get_scene_info",
        "bloxbot_validate_model_geometry",
      ].filter((name) => names.has(name)),
      resource: "studio",
      approvalRequired: false,
      condition:
        "feed actual measurements from discovered geometry/property tools to the validator; the validator does not fetch measurements",
      status:
        names.has("inspect_instance") ||
        names.has("get_scene_info") ||
        names.has("bloxbot_validate_model_geometry")
          ? "conditional"
          : "blocked",
    },
    {
      id: "visual-inspection",
      title: "Inspect and refine",
      purpose:
        "Capture supported views, identify concrete deficiencies, and modify only affected components.",
      dependencies: ["spatial-validation"],
      toolCandidates: ["screen_capture", "look"].filter((name) => names.has(name)),
      resource: "studio",
      approvalRequired: false,
      condition: "only when a real screenshot/view tool is advertised",
      status: names.has("screen_capture") || names.has("look") ? "conditional" : "blocked",
    },
  ];
  const graph = buildModelingDependencyGraph(tasks);
  const blockedSteps = tasks.filter((task) => task.status === "blocked").map((task) => task.id);
  return {
    components: [],
    dependencyGraph: { ...graph, concurrencyLimit: 1 },
    tasks,
    initialReadiness: getModelingTaskReadiness(tasks),
    blockedSteps,
    maximumRefinementIterations: iterationLimit,
  };
}

export function buildModelingDependencyGraph(tasks: readonly ModelingTask[]): {
  valid: boolean;
  order: string[];
  batches: string[][];
} {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  if (byId.size !== tasks.length) return { valid: false, order: [], batches: [] };
  const remaining = new Set(byId.keys());
  const completed = new Set<string>();
  const batches: string[][] = [];
  while (remaining.size > 0) {
    const ready = Array.from(remaining)
      .filter((id) =>
        (byId.get(id)?.dependencies ?? []).every((dependency) => completed.has(dependency)),
      )
      .sort();
    if (ready.length === 0) return { valid: false, order: [], batches: [] };
    batches.push(ready);
    for (const id of ready) {
      completed.add(id);
      remaining.delete(id);
    }
  }
  return { valid: true, order: batches.flat(), batches };
}

export function getModelingTaskReadiness(
  tasks: readonly ModelingTask[],
  completedTaskIds: readonly string[] = [],
  failedTaskIds: readonly string[] = [],
): ModelAssemblyPlan["initialReadiness"] {
  const completed = new Set(completedTaskIds);
  const failed = new Set(failedTaskIds);
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const blocked = new Set(tasks.filter((task) => task.status === "blocked").map((task) => task.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of tasks) {
      if (
        !blocked.has(task.id) &&
        task.dependencies.some((id) => failed.has(id) || blocked.has(id))
      ) {
        blocked.add(task.id);
        changed = true;
      }
    }
  }

  return {
    readyTaskIds: tasks
      .filter(
        (task) =>
          task.status !== "blocked" &&
          !completed.has(task.id) &&
          !failed.has(task.id) &&
          !blocked.has(task.id) &&
          task.dependencies.every((id) => completed.has(id)),
      )
      .map((task) => task.id),
    waitingTaskIds: tasks
      .filter(
        (task) =>
          task.status !== "blocked" &&
          !completed.has(task.id) &&
          !failed.has(task.id) &&
          !blocked.has(task.id) &&
          task.dependencies.some((id) => !completed.has(id) && !failed.has(id)),
      )
      .map((task) => task.id),
    blockedTaskIds: tasks.filter((task) => blocked.has(task.id)).map((task) => task.id),
    failedTaskIds: tasks
      .filter((task) => failed.has(task.id) && taskMap.has(task.id))
      .map((task) => task.id),
  };
}

function validBounds(bounds: Bounds3): boolean {
  return (
    bounds.min.length === 3 &&
    bounds.max.length === 3 &&
    bounds.min.every(Number.isFinite) &&
    bounds.max.every(Number.isFinite) &&
    bounds.min.every((value, index) => value <= bounds.max[index])
  );
}

export function validateObservedModelGeometry(
  observation: ObservedModelGeometry,
): ObservedModelGeometryValidation {
  if (!validBounds(observation.observedBounds)) {
    throw new TypeError("observedBounds must have finite min/max vectors with min <= max.");
  }
  if (
    observation.expectedDimensions.length !== 3 ||
    observation.expectedDimensions.some((value) => !Number.isFinite(value) || value <= 0)
  ) {
    throw new TypeError("expectedDimensions must contain three finite positive values.");
  }
  const tolerance = observation.toleranceStuds === undefined ? 1 : observation.toleranceStuds;
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 128) {
    throw new RangeError("toleranceStuds must be between 0 and 128.");
  }

  const measuredDimensions = boundsSize(observation.observedBounds);
  const checks: ObservedModelGeometryValidation["checks"] = [];
  const dimensionalError = measuredDimensions.some(
    (measured, index) => Math.abs(measured - observation.expectedDimensions[index]) > tolerance,
  );
  checks.push({
    id: "dimensions",
    status: dimensionalError ? "failed" : "passed",
    message: dimensionalError
      ? "Observed bounds exceed the permitted dimensional tolerance."
      : "Observed bounds are within the permitted dimensional tolerance.",
  });

  const expectedPivot = observation.expectedPivot;
  const observedPivot = observation.observedPivot;
  if (expectedPivot !== undefined && observedPivot !== undefined) {
    const validPivot = (pivot: Vector3) =>
      pivot.length === 3 && pivot.every((coordinate) => Number.isFinite(coordinate));
    if (!validPivot(expectedPivot) || !validPivot(observedPivot)) {
      throw new TypeError("Expected and observed pivots must contain three finite coordinates.");
    }
    const pivotDistance = Math.hypot(
      ...expectedPivot.map((coordinate, index) => coordinate - observedPivot[index]),
    );
    const passed = pivotDistance <= tolerance;
    checks.push({
      id: "pivot",
      status: passed ? "passed" : "failed",
      message: passed
        ? "Observed pivot is within tolerance of the expected pivot."
        : "Observed pivot exceeds the permitted distance from the expected pivot.",
    });
  } else {
    checks.push({
      id: "pivot",
      status: "unavailable",
      message: "Expected and observed pivot coordinates were not both supplied.",
    });
  }

  if (observation.expectedGroundY !== undefined) {
    const grounded =
      Math.abs(observation.observedBounds.min[1] - observation.expectedGroundY) <= tolerance;
    checks.push({
      id: "ground-contact",
      status: grounded ? "passed" : "failed",
      message: grounded
        ? "Observed minimum Y is within tolerance of the expected ground plane."
        : "Observed minimum Y does not match the expected ground plane.",
    });
  } else {
    checks.push({
      id: "ground-contact",
      status: "unavailable",
      message: "No expected ground plane was supplied.",
    });
  }

  if (observation.componentBounds) {
    const componentIssues = observation.componentBounds.filter(
      ({ bounds }) =>
        !validBounds(bounds) ||
        bounds.min.some(
          (value, axis) => value < observation.observedBounds.min[axis] - tolerance,
        ) ||
        bounds.max.some((value, axis) => value > observation.observedBounds.max[axis] + tolerance),
    );
    checks.push({
      id: "component-bounds",
      status: componentIssues.length === 0 ? "passed" : "failed",
      message:
        componentIssues.length === 0
          ? "All supplied component bounds fit within the observed root bounds."
          : `Component bounds exceed the root bounds: ${componentIssues.map(({ id }) => id).join(", ")}.`,
    });
  } else {
    checks.push({
      id: "component-bounds",
      status: "unavailable",
      message: "No component-level bounds were supplied.",
    });
  }

  if (observation.collisionChecks && observation.collisionChecks.length > 0) {
    const mismatches = observation.collisionChecks.filter(
      ({ expected, observed }) =>
        expected.canCollide !== observed.canCollide ||
        expected.canTouch !== observed.canTouch ||
        expected.canQuery !== observed.canQuery,
    );
    checks.push({
      id: "collision",
      status: mismatches.length === 0 ? "passed" : "failed",
      message:
        mismatches.length === 0
          ? "Observed collision, touch, and query flags match the supplied intent."
          : `Collision flags differ from intent for: ${mismatches.map(({ componentId }) => componentId).join(", ")}.`,
    });
  } else {
    checks.push({
      id: "collision",
      status: "unavailable",
      message: "No expected and observed collision flags were supplied.",
    });
  }

  if (observation.expectedHierarchy && observation.observedHierarchy) {
    const expected = new Set(observation.expectedHierarchy);
    const observed = new Set(observation.observedHierarchy);
    const missing = [...expected].filter((path) => !observed.has(path));
    const unexpected = [...observed].filter((path) => !expected.has(path));
    checks.push({
      id: "hierarchy",
      status: missing.length === 0 && unexpected.length === 0 ? "passed" : "failed",
      message:
        missing.length === 0 && unexpected.length === 0
          ? "Observed hierarchy paths match the supplied expected paths."
          : `Hierarchy mismatch; missing: ${missing.join(", ") || "none"}; unexpected: ${unexpected.join(", ") || "none"}.`,
    });
  } else {
    checks.push({
      id: "hierarchy",
      status: "unavailable",
      message: "Expected and observed hierarchy paths were not both supplied.",
    });
  }

  const componentMap = new Map(
    (observation.componentBounds ?? []).map((component) => [component.id, component.bounds]),
  );
  if (observation.attachmentChecks) {
    const invalidAttachments = observation.attachmentChecks.filter((attachment) => {
      const parent = componentMap.get(attachment.parentId);
      const child = componentMap.get(attachment.childId);
      return (
        !parent ||
        !child ||
        !validBounds(parent) ||
        !validBounds(child) ||
        !Number.isFinite(attachment.maximumDistance) ||
        attachment.maximumDistance < 0 ||
        !validateAttachment(parent, child, attachment.maximumDistance).valid
      );
    });
    checks.push({
      id: "attachments",
      status: invalidAttachments.length === 0 ? "passed" : "failed",
      message:
        invalidAttachments.length === 0
          ? "All supplied component attachment pairs are within their measured distance limits."
          : `Attachment checks failed or lacked component bounds: ${invalidAttachments
              .map(({ parentId, childId }) => `${parentId}->${childId}`)
              .join(", ")}.`,
    });
  } else {
    checks.push({
      id: "attachments",
      status: "unavailable",
      message: "No measured attachment pairs were supplied.",
    });
  }

  if (observation.forbiddenOverlaps) {
    const overlapping = observation.forbiddenOverlaps.filter((pair) => {
      const first = componentMap.get(pair.firstId);
      const second = componentMap.get(pair.secondId);
      return (
        !first ||
        !second ||
        !validBounds(first) ||
        !validBounds(second) ||
        boundsOverlap(first, second)
      );
    });
    checks.push({
      id: "forbidden-overlap",
      status: overlapping.length === 0 ? "passed" : "failed",
      message:
        overlapping.length === 0
          ? "No supplied forbidden component pair overlaps."
          : `Forbidden overlaps or missing bounds: ${overlapping
              .map(({ firstId, secondId }) => `${firstId}/${secondId}`)
              .join(", ")}.`,
    });
  } else {
    checks.push({
      id: "forbidden-overlap",
      status: "unavailable",
      message: "No forbidden-overlap pairs were supplied.",
    });
  }

  if (observation.expectedMaterials && observation.observedMaterials) {
    const observed = new Set(
      observation.observedMaterials.map((material) => material.toLowerCase()),
    );
    const missing = observation.expectedMaterials.filter(
      (material) => !observed.has(material.toLowerCase()),
    );
    checks.push({
      id: "materials",
      status: missing.length === 0 ? "passed" : "failed",
      message:
        missing.length === 0
          ? "All expected material labels appear in the supplied observation."
          : `Expected material labels are absent: ${missing.join(", ")}.`,
    });
  } else {
    checks.push({
      id: "materials",
      status: "unavailable",
      message: "Expected and observed material labels were not both supplied.",
    });
  }

  if (
    observation.triangleCount !== undefined &&
    (!Number.isInteger(observation.triangleCount) || observation.triangleCount < 0)
  ) {
    throw new RangeError("triangleCount must be a non-negative integer.");
  }
  if (
    observation.triangleBudget !== undefined &&
    (!Number.isInteger(observation.triangleBudget) || observation.triangleBudget < 0)
  ) {
    throw new RangeError("triangleBudget must be a non-negative integer.");
  }
  const triangleBudgetWarning =
    observation.triangleCount !== undefined &&
    observation.triangleBudget !== undefined &&
    observation.triangleCount > observation.triangleBudget
      ? `Observed triangle count (${observation.triangleCount}) exceeds the supplied heuristic budget (${observation.triangleBudget}); review before optimizing.`
      : null;
  if (observation.triangleCount !== undefined && observation.triangleBudget !== undefined) {
    checks.push({
      id: "triangle-budget",
      status: observation.triangleCount <= observation.triangleBudget ? "passed" : "failed",
      message:
        observation.triangleCount <= observation.triangleBudget
          ? "Observed triangle count is within the supplied heuristic budget."
          : "Observed triangle count exceeds the supplied heuristic budget.",
    });
  } else {
    checks.push({
      id: "triangle-budget",
      status: "unavailable",
      message: "Observed triangle count and heuristic budget were not both supplied.",
    });
  }

  const failed = checks.some((check) => check.status === "failed");
  const incomplete = checks.some((check) => check.status === "unavailable");
  return {
    status: failed ? "needs_refinement" : incomplete ? "incomplete" : "passed",
    productionReadiness: "blocked_visual_review",
    measuredDimensions,
    checks,
    triangleBudgetWarning,
    visualInspection: "not_performed",
    visualInspectionRequired: true,
    evidenceCaveat:
      "The geometry measurements were caller-provided. This validator did not fetch MCP data, inspect a Blender/Studio scene, or perform visual QA.",
  };
}

export function planAdvanced3DModel(request: ModelPlanningRequest): Advanced3DModelPlan {
  const prompt = request.prompt.trim();
  if (!request.name.trim() || !prompt) throw new TypeError("Model name and prompt are required.");
  if (request.dimensions !== undefined && !validDimensions(request.dimensions)) {
    throw new RangeError(
      "dimensions must contain three finite values greater than 0 and no greater than 2048.",
    );
  }
  const preferences = normalizePreferences(request.preferences);
  const category =
    !request.category || request.category === "auto" ? inferCategory(prompt) : request.category;
  const dimensions = request.dimensions ?? defaultDimensions(category);
  const complexity = inferComplexity(category, prompt);
  const localLibrary = new SmartAssetLibrary(request.libraryEntries ?? DEFAULT_LIBRARY_INDEX);
  const localMatches = localLibrary.search({
    keyword: request.name,
    commercialOnly: true,
    maxTriangles: preferences.geometryQuality === "performance" ? 5000 : 50000,
  });
  const toolNames = Array.from(new Set(request.tools.map((tool) => tool.name))).sort();
  const candidates = buildCandidates(
    category,
    complexity,
    request.tools,
    localMatches,
    preferences,
  );
  const selected = candidates.find((candidate) => candidate.available) ?? null;
  const parts = makeComponents(category, dimensions, prompt, request.seed ?? 42);
  const promptRequirements = enhanceVisualPrompt(prompt, promptTemplateCategory(category, prompt), {
    dimensionsStuds: dimensions,
    dimensionSource: request.dimensions ? "user" : "estimated",
    components: parts.map(({ name, purpose }) => ({ name, purpose })),
  });
  const rootBounds = boundsFromCenterSize([0, dimensions[1] / 2, 0], dimensions);
  const groundAlignment = alignBoundsToGround(rootBounds, {
    position: [0, 0, 0],
    rotationDegrees: [0, 0, 0],
    scale: [1, 1, 1],
  });
  const materialAssignments = materialPlan(category, prompt, request.tools);
  const referenceImageSupport =
    selected?.tools
      .map((name) => readReferenceInputShape(findTool(request.tools, name)?.inputSchema))
      .find((shape): shape is ReferenceInputShape => shape !== null) ?? null;
  const textureTools = ["generate_texture", "generate_material"].filter((name) =>
    request.tools.some((tool) => tool.name === name),
  );
  const hasCustomMesh = [
    "roblox_mesh_generation",
    "blender_modeling",
    "procedural_modeling",
    "modular_asset_assembly",
  ].includes(selected?.strategy ?? "");
  const assembly = taskGraph(selected, request.tools, preferences.iterationLimit);
  assembly.components = parts;

  return {
    planningOnly: true,
    executionStarted: false,
    model: {
      category,
      appearance: prompt,
      architecturalStyle:
        request.style?.trim() ||
        (category === "building"
          ? "style inferred from prompt; confirm before modeling"
          : "not specified"),
      complexity,
      dimensionsStuds: dimensions,
      dimensionSource: request.dimensions ? "user" : "estimated",
      topology:
        category === "vehicle"
          ? "Separate body, chassis, glazing, and independently pivoted wheel assemblies."
          : category === "building"
            ? "Separate structural shell, facade modules, openings, entrance, and roof."
            : category === "character"
              ? "Keep visual mesh separate from Roblox-compatible skeleton and collision volumes."
              : complexity === "simple"
                ? "Use a clean low-complexity silhouette with collision separated when needed."
                : "Use logical mesh components with controlled topology and inspectable pivots.",
      movingComponents:
        category === "vehicle"
          ? ["wheel assemblies", ...(/\b(door|moving)\b/i.test(prompt) ? ["doors"] : [])]
          : /\b(hinge|moving|animated)\b/i.test(prompt)
            ? ["requested moving component; define pivot from observed geometry"]
            : [],
      requiresRigging: category === "character",
      separateMeshComponents: complexity !== "simple" || category === "character",
      modularConstruction: ["building", "environment", "vehicle", "modular_component"].includes(
        category,
      ),
      blenderSuitable: ["complex", "moderate"].includes(complexity),
      robloxNativeSufficient:
        category === "technical_part" || (complexity === "simple" && category !== "character"),
      existingAssetPreferred: preferences.assetReuse !== "avoid",
      performanceProfile: preferences.geometryQuality,
      robloxCompatibility: [
        "Confirm units, orientation, hierarchy, and pivots from actual tool observations.",
        "Keep visible geometry separate from collision where that improves physics or cost.",
        "Do not infer Roblox import support from Blender geometry or export alone.",
      ],
    },
    strategyCandidates: candidates,
    selectedStrategy: selected?.strategy ?? null,
    selectedTools: selected?.tools ?? [],
    geometryPlan: {
      topologyStrategy:
        selected?.rationale ?? "No supported modeling route is currently available.",
      componentIds: parts.map((component) => component.id),
    },
    visualRequirements: {
      promptCategory: promptRequirements.category,
      enhancedPrompt: promptRequirements.enhancedPrompt,
      styleKeywords: promptRequirements.styleKeywords,
      materialKeywords: promptRequirements.materialKeywords,
      negativePrompt: promptRequirements.negativePrompt,
      recommendedTriangleBudget: promptRequirements.robloxBudgets.maxRecommendedTriangles,
      recommendedCollisionFidelity: promptRequirements.robloxBudgets.recommendedCollisionFidelity,
      note: "Prompt-template budgets are heuristic guidance, not verified geometry measurements or platform guarantees.",
    },
    materials: materialAssignments,
    textures: {
      required: materialAssignments.some((material) => material.requiresTexture),
      maps: ["color", "normal", "roughness", "metalness"],
      requiresUV: hasCustomMesh,
      availableGenerationTools: textureTools,
      referenceImageInput: referenceImageSupport,
    },
    referenceImageUsage: {
      enabled: preferences.referenceImageUsage,
      supportedInput: preferences.referenceImageUsage ? referenceImageSupport : null,
      note: !preferences.referenceImageUsage
        ? "Reference-image use is disabled by the current preference."
        : referenceImageSupport
          ? "The selected tool schema exposes this reference argument; attach images only through the existing schema-aware preparation workflow."
          : "No selected generation tool schema exposes a reference-image argument; do not invent one or claim a reference was used.",
    },
    uv: {
      required: hasCustomMesh,
      method:
        category === "building"
          ? "Unwrap facade, roof, and repeated modules separately; use consistent texel density and hide seams at corners."
          : category === "vehicle"
            ? "Unwrap body panels and separate wheel/glass materials; preserve consistent texel density."
            : "Unwrap each custom mesh using seams appropriate to its silhouette; validate stretch and packing.",
      texelDensity: "consistent_per_asset",
      seams: "Place seams on hidden or low-visibility surfaces where possible.",
      verified: false,
    },
    spatialPlacement: {
      localBounds: rootBounds,
      groundAlignedTransform: groundAlignment.transform,
      pivot: [0.5, 0, 0.5],
      placementsUseComponentBounds: true,
      actualGeometryObserved: false,
    },
    assembly,
    validation: {
      status: "not_inspected",
      actualGeometryInspected: false,
      checks: [
        {
          id: "geometry-bounds",
          status: "not_inspected",
          requirement: "Measure actual component bounds and compare against planned scale.",
        },
        {
          id: "pivots-attachments",
          status: "not_inspected",
          requirement:
            "Confirm pivots and attachment points using observed geometry/instance properties.",
        },
        {
          id: "ground-contact",
          status: "not_inspected",
          requirement:
            "Verify feet, wheels, foundation, or collision bounds contact the intended surface.",
        },
        {
          id: "materials-uv",
          status: "not_inspected",
          requirement: "Inspect material slots, UVs, textures, and Roblox compatibility.",
        },
        {
          id: "visual-quality",
          status: "not_inspected",
          requirement:
            "Inspect a real viewport or Studio capture and refine only observed defects.",
        },
      ],
      note: "This result is a plan only. No live geometry, Studio instance, Blender scene, screenshot, or generation result was inspected.",
    },
    assetSearch: {
      performed: false,
      localMatches: localMatches.map((entry) => ({
        id: entry.id,
        name: entry.name,
        licenseType: entry.license.type,
        fileFormat: entry.fileFormat,
      })),
      searchToolAvailable: request.tools.some((tool) => tool.name === "search_asset"),
      licenseMustBeReviewedBeforeUse: true,
    },
    capabilities: {
      availableToolNames: toolNames,
      referenceImageSupport,
      blenderModelingTool: blenderModelingTool(request.tools),
      robloxImportTool: importTool(request.tools),
    },
    limitations: [
      "No tools were invoked; availability reflects only the supplied live, schema-validated tool list.",
      "Estimated dimensions are planning defaults, not measurements of generated geometry.",
      "Catalog results, creator licensing, import compatibility, and tool success must be verified at execution time.",
      "Inspection, refinement, and Roblox import remain blocked until actual tools return observations or confirm the operation.",
    ],
  };
}
