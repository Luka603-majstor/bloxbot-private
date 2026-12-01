import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import {
  AssetDecisionEngine,
  type DecisionRequest,
} from "./decision/AssetDecisionEngine";
import { AssetSecurityInspector } from "./decision/AssetSecurityInspector";
import { LIVE_BLENDER_TOOL_PREFIX, liveBlenderToolSchemaError } from "../services/BlenderMcpBridge";
import { RobloxCapabilityRegistry } from "./mcp/RobloxToolRegistry";
import { parseToolInputSchema } from "./mcp/RobloxToolSchemas";
import type { VisualAssetType } from "./planner/VisualPlanTypes";
import {
  MODELING_STRATEGIES,
  planAdvanced3DModel,
  validateObservedModelGeometry,
  type ModelCategory,
  type ObservedModelGeometry,
  type ModelingPreferences,
} from "../../src/lib/advanced3DModeling";
import { DEFAULT_LIBRARY_INDEX } from "./library/SmartAssetLibrary";

export const ADVANCED_3D_MODELING_TOOL_NAME = "bloxbot_plan_3d_model";
export const MODEL_GEOMETRY_VALIDATION_TOOL_NAME = "bloxbot_validate_model_geometry";
export const ASSET_SCRIPT_INSPECTION_TOOL_NAME = "bloxbot_inspect_asset_scripts";

const vectorSchema = {
  type: "array",
  minItems: 3,
  maxItems: 3,
  items: { type: "number" },
};

const boundsSchema = {
  type: "object",
  properties: { min: vectorSchema, max: vectorSchema },
  required: ["min", "max"],
  additionalProperties: false,
};

export const advanced3DModelingTool: Tool = {
  name: ADVANCED_3D_MODELING_TOOL_NAME,
  description:
    "Analyze one requested Roblox model and plan geometry, materials, spatial placement, asset reuse, live-tool strategy, and a dependency-aware modeling workflow. Planning only: it never invokes Studio/Blender generation, imports assets, edits a scene, or claims visual verification.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        minLength: 1,
        maxLength: 4000,
        description: "What the model should look like and how it should be used.",
      },
      model_name: {
        type: "string",
        minLength: 1,
        maxLength: 120,
        description: "Short object name; defaults to the request prompt.",
      },
      category: {
        type: "string",
        enum: [
          "auto",
          "building",
          "vehicle",
          "furniture",
          "vegetation",
          "character",
          "environment",
          "modular_component",
          "technical_part",
          "surface_material",
          "prop",
        ],
      },
      dimensions: {
        type: "array",
        minItems: 3,
        maxItems: 3,
        items: { type: "number", exclusiveMinimum: 0, maximum: 2048 },
        description: "Optional width, height, and depth in studs.",
      },
      style: { type: "string", maxLength: 120 },
      modeling_strategy: {
        type: "string",
        enum: ["auto", ...MODELING_STRATEGIES],
      },
      asset_reuse: { type: "string", enum: ["prefer", "balanced", "avoid"] },
      geometry_quality: { type: "string", enum: ["performance", "balanced", "high"] },
      detail_level: { type: "string", enum: ["low", "balanced", "high"] },
      iteration_limit: { type: "integer", minimum: 0, maximum: 3 },
      reference_image_usage: { type: "boolean" },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
};

export const modelGeometryValidationTool: Tool = {
  name: MODEL_GEOMETRY_VALIDATION_TOOL_NAME,
  description:
    "Check caller-supplied observed dimensions, pivot, component containment, collision flags, hierarchy paths, attachment distances, forbidden overlaps, ground contact, material labels, and triangle budget. Supply values from actual discovered Blender/Studio results. A passing measurement report is not production-ready until visual inspection is performed.",
  inputSchema: {
    type: "object",
    properties: {
      expected_dimensions: vectorSchema,
      observed_bounds: boundsSchema,
      expected_pivot: vectorSchema,
      observed_pivot: vectorSchema,
      component_bounds: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, bounds: boundsSchema },
          required: ["id", "bounds"],
          additionalProperties: false,
        },
      },
      collision_checks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            component_id: { type: "string", minLength: 1 },
            expected: {
              type: "object",
              properties: {
                can_collide: { type: "boolean" },
                can_touch: { type: "boolean" },
                can_query: { type: "boolean" },
              },
              required: ["can_collide", "can_touch", "can_query"],
              additionalProperties: false,
            },
            observed: {
              type: "object",
              properties: {
                can_collide: { type: "boolean" },
                can_touch: { type: "boolean" },
                can_query: { type: "boolean" },
              },
              required: ["can_collide", "can_touch", "can_query"],
              additionalProperties: false,
            },
          },
          required: ["component_id", "expected", "observed"],
          additionalProperties: false,
        },
      },
      expected_hierarchy: { type: "array", items: { type: "string" } },
      observed_hierarchy: { type: "array", items: { type: "string" } },
      attachment_checks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            parent_id: { type: "string" },
            child_id: { type: "string" },
            maximum_distance: { type: "number", minimum: 0 },
          },
          required: ["parent_id", "child_id", "maximum_distance"],
          additionalProperties: false,
        },
      },
      forbidden_overlaps: {
        type: "array",
        items: {
          type: "object",
          properties: { first_id: { type: "string" }, second_id: { type: "string" } },
          required: ["first_id", "second_id"],
          additionalProperties: false,
        },
      },
      expected_ground_y: { type: "number" },
      triangle_count: { type: "integer", minimum: 0 },
      triangle_budget: { type: "integer", minimum: 0 },
      expected_materials: { type: "array", items: { type: "string" } },
      observed_materials: { type: "array", items: { type: "string" } },
      tolerance_studs: { type: "number", minimum: 0, maximum: 128 },
    },
    required: ["expected_dimensions", "observed_bounds"],
    additionalProperties: false,
  },
};

export const assetScriptInspectionTool: Tool = {
  name: ASSET_SCRIPT_INSPECTION_TOOL_NAME,
  description:
    "Heuristically inspect Luau source returned by live asset inspection tools for known suspicious patterns. This never executes, disables, removes, or certifies scripts and does not replace manual review.",
  inputSchema: {
    type: "object",
    properties: {
      scripts: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        items: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: 200 },
            source: { type: "string", maxLength: 100000 },
          },
          required: ["name", "source"],
          additionalProperties: false,
        },
      },
    },
    required: ["scripts"],
    additionalProperties: false,
  },
};

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function assetType(category: ModelCategory): VisualAssetType {
  if (category === "building") return "building";
  if (category === "environment") return "complete_scene";
  if (category === "character") return "character";
  if (category === "surface_material") return "surface_material";
  if (category === "modular_component" || category === "technical_part") {
    return "modular_component";
  }
  return "individual_3d_asset";
}

function validatedTools(tools: readonly Tool[]): Tool[] {
  const registry = new RobloxCapabilityRegistry();
  registry.registerAdvertisedTools(tools);
  return tools.filter((tool) => {
    if (tool.name.startsWith(LIVE_BLENDER_TOOL_PREFIX)) {
      return liveBlenderToolSchemaError(tool) === null;
    }
    if (tool.name.startsWith("bloxbot_plan_")) return false;
    if (tool.name === "bloxbot_generate_blender_asset") {
      return parseToolInputSchema(tool.inputSchema).state === "ok";
    }
    return registry.isToolUsable(tool.name);
  });
}

export function planAdvanced3DModelTool(
  args: Record<string, unknown>,
  discoveredTools: readonly Tool[],
): CallToolResult {
  const allowed = new Set([
    "prompt",
    "model_name",
    "category",
    "dimensions",
    "style",
    "modeling_strategy",
    "asset_reuse",
    "geometry_quality",
    "detail_level",
    "iteration_limit",
    "reference_image_usage",
  ]);
  if (Object.keys(args).some((key) => !allowed.has(key))) {
    return errorResult("The 3D model planner received unsupported arguments.");
  }

  const prompt = args.prompt;
  const name = args.model_name ?? (typeof prompt === "string" ? prompt.trim().slice(0, 120) : "");
  if (
    typeof prompt !== "string" ||
    prompt.trim().length === 0 ||
    prompt.length > 4000 ||
    typeof name !== "string" ||
    name.trim().length === 0 ||
    name.length > 120
  ) {
    return errorResult("prompt must be non-empty (max 4000 characters); model_name must be non-empty (max 120 characters).");
  }

  const dimensions = args.dimensions;
  if (
    dimensions !== undefined &&
    (!Array.isArray(dimensions) ||
      dimensions.length !== 3 ||
      dimensions.some(
        (value) => typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 2048,
      ))
  ) {
    return errorResult("dimensions must contain three finite positive values no greater than 2048 studs.");
  }

  const validCategory = (
    value: unknown,
  ): value is ModelCategory | "auto" =>
    typeof value === "string" &&
    [
      "auto",
      "building",
      "vehicle",
      "furniture",
      "vegetation",
      "character",
      "environment",
      "modular_component",
      "technical_part",
      "surface_material",
      "prop",
    ].includes(value);
  const strategy = args.modeling_strategy ?? "auto";
  if (strategy !== "auto" && !MODELING_STRATEGIES.includes(strategy as (typeof MODELING_STRATEGIES)[number])) {
    return errorResult("modeling_strategy is not supported.");
  }
  const category = args.category ?? "auto";
  if (!validCategory(category)) return errorResult("category is not supported.");

  const preferences: Partial<ModelingPreferences> = {
    strategy: strategy as ModelingPreferences["strategy"],
    ...(args.asset_reuse === undefined ? {} : { assetReuse: args.asset_reuse as ModelingPreferences["assetReuse"] }),
    ...(args.geometry_quality === undefined
      ? {}
      : { geometryQuality: args.geometry_quality as ModelingPreferences["geometryQuality"] }),
    ...(args.detail_level === undefined
      ? {}
      : { detailLevel: args.detail_level as ModelingPreferences["detailLevel"] }),
    ...(args.iteration_limit === undefined
      ? {}
      : { iterationLimit: args.iteration_limit as number }),
    ...(args.reference_image_usage === undefined
      ? {}
      : { referenceImageUsage: args.reference_image_usage as boolean }),
  };
  if (
    (preferences.assetReuse !== undefined &&
      !["prefer", "balanced", "avoid"].includes(preferences.assetReuse)) ||
    (preferences.geometryQuality !== undefined &&
      !["performance", "balanced", "high"].includes(preferences.geometryQuality)) ||
    (preferences.detailLevel !== undefined &&
      !["low", "balanced", "high"].includes(preferences.detailLevel)) ||
    (preferences.iterationLimit !== undefined &&
      (!Number.isInteger(preferences.iterationLimit) ||
        preferences.iterationLimit < 0 ||
        preferences.iterationLimit > 3)) ||
    (args.reference_image_usage !== undefined &&
      typeof args.reference_image_usage !== "boolean") ||
    (args.style !== undefined && (typeof args.style !== "string" || args.style.length > 120))
  ) {
    return errorResult("One or more modeling preference values are invalid.");
  }

  const tools = validatedTools(discoveredTools);
  try {
    const plan = planAdvanced3DModel({
      prompt,
      name,
      category,
      ...(dimensions === undefined ? {} : { dimensions: dimensions as [number, number, number] }),
      ...(typeof args.style === "string" ? { style: args.style } : {}),
      preferences,
      tools,
      libraryEntries: DEFAULT_LIBRARY_INDEX,
    });

    const registry = new RobloxCapabilityRegistry();
    registry.registerAdvertisedTools(tools);
    const blenderAvailable = plan.capabilities.blenderModelingTool !== null;
    const request: DecisionRequest = {
      name,
      prompt,
      category: plan.model.category,
      assetType: assetType(plan.model.category),
      isCustomGeometry: plan.model.complexity === "complex",
    };
    const legacyDecision = new AssetDecisionEngine().decideStrategy(request, {
      registry,
      blenderAvailable,
      blenderVersion: null,
      assetManagerRunning: tools.some((tool) => tool.name === "bloxbot_generate_blender_asset"),
    });
    const output = {
      ...plan,
      legacyAssetDecision: {
        strategy: legacyDecision.strategy,
        recommendedTool: legacyDecision.recommendedTool,
        reason: legacyDecision.reason,
        requiresSafetyInspection: legacyDecision.requiresSafetyInspection,
        validationRequirements: legacyDecision.validationRequirements,
      },
    };
    return {
      content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
    };
  } catch (cause) {
    return errorResult(
      cause instanceof Error ? `3D modeling plan failed: ${cause.message}` : "3D modeling plan failed.",
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readVector(value: unknown, name: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new TypeError(`${name} must contain three finite numbers.`);
  }
  const [x, y, z] = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof z !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    throw new TypeError(`${name} must contain three finite numbers.`);
  }
  return [x, y, z];
}

function readBounds(value: unknown, name: string): ObservedModelGeometry["observedBounds"] {
  if (!isRecord(value)) throw new TypeError(`${name} must be an object with min and max vectors.`);
  return {
    min: readVector(value.min, `${name}.min`),
    max: readVector(value.max, `${name}.max`),
  };
}

function readStringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === "string")) {
    throw new TypeError(`${name} must be an array of strings.`);
  }
  return value;
}

function readOptionalFiniteNumber(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${key} must be a finite number.`);
  }
  return value;
}

function readOptionalInteger(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`${key} must be a non-negative integer.`);
  }
  return value;
}

export function validateModelGeometryTool(args: Record<string, unknown>): CallToolResult {
  try {
    const allowed = new Set([
      "expected_dimensions",
      "observed_bounds",
      "expected_pivot",
      "observed_pivot",
      "component_bounds",
      "collision_checks",
      "expected_hierarchy",
      "observed_hierarchy",
      "attachment_checks",
      "forbidden_overlaps",
      "expected_ground_y",
      "triangle_count",
      "triangle_budget",
      "expected_materials",
      "observed_materials",
      "tolerance_studs",
    ]);
    if (Object.keys(args).some((key) => !allowed.has(key))) {
      throw new TypeError("The geometry validator received unsupported arguments.");
    }

    let componentBounds: ObservedModelGeometry["componentBounds"];
    if (args.component_bounds !== undefined) {
      if (!Array.isArray(args.component_bounds)) {
        throw new TypeError("component_bounds must be an array.");
      }
      componentBounds = args.component_bounds.map((item, index) => {
        if (!isRecord(item) || typeof item.id !== "string") {
          throw new TypeError(`component_bounds[${index}] must include a string id and bounds.`);
        }
        return {
          id: item.id,
          bounds: readBounds(item.bounds, `component_bounds[${index}].bounds`),
        };
      });
    }
    let collisionChecks: ObservedModelGeometry["collisionChecks"];
    if (args.collision_checks !== undefined) {
      if (!Array.isArray(args.collision_checks)) {
        throw new TypeError("collision_checks must be an array.");
      }
      collisionChecks = args.collision_checks.map((item, index) => {
        if (
          !isRecord(item) ||
          typeof item.component_id !== "string" ||
          !isRecord(item.expected) ||
          !isRecord(item.observed)
        ) {
          throw new TypeError(`collision_checks[${index}] must include component_id, expected, and observed flags.`);
        }
        const readFlags = (flags: Record<string, unknown>, label: string) => {
          if (
            typeof flags.can_collide !== "boolean" ||
            typeof flags.can_touch !== "boolean" ||
            typeof flags.can_query !== "boolean"
          ) {
            throw new TypeError(`${label} must contain boolean can_collide, can_touch, and can_query values.`);
          }
          return {
            canCollide: flags.can_collide,
            canTouch: flags.can_touch,
            canQuery: flags.can_query,
          };
        };
        return {
          componentId: item.component_id,
          expected: readFlags(item.expected, `collision_checks[${index}].expected`),
          observed: readFlags(item.observed, `collision_checks[${index}].observed`),
        };
      });
    }
    let attachmentChecks: ObservedModelGeometry["attachmentChecks"];
    if (args.attachment_checks !== undefined) {
      if (!Array.isArray(args.attachment_checks)) {
        throw new TypeError("attachment_checks must be an array.");
      }
      attachmentChecks = args.attachment_checks.map((item, index) => {
        if (
          !isRecord(item) ||
          typeof item.parent_id !== "string" ||
          typeof item.child_id !== "string"
        ) {
          throw new TypeError(`attachment_checks[${index}] must include parent_id, child_id, and maximum_distance.`);
        }
        const maximumDistance = item.maximum_distance;
        if (typeof maximumDistance !== "number" || !Number.isFinite(maximumDistance)) {
          throw new TypeError(`attachment_checks[${index}].maximum_distance must be finite.`);
        }
        return {
          parentId: item.parent_id,
          childId: item.child_id,
          maximumDistance,
        };
      });
    }
    let forbiddenOverlaps: ObservedModelGeometry["forbiddenOverlaps"];
    if (args.forbidden_overlaps !== undefined) {
      if (!Array.isArray(args.forbidden_overlaps)) {
        throw new TypeError("forbidden_overlaps must be an array.");
      }
      forbiddenOverlaps = args.forbidden_overlaps.map((item, index) => {
        if (
          !isRecord(item) ||
          typeof item.first_id !== "string" ||
          typeof item.second_id !== "string"
        ) {
          throw new TypeError(`forbidden_overlaps[${index}] must include first_id and second_id.`);
        }
        return { firstId: item.first_id, secondId: item.second_id };
      });
    }

    const expectedGroundY = readOptionalFiniteNumber(args, "expected_ground_y");
    const triangleCount = readOptionalInteger(args, "triangle_count");
    const triangleBudget = readOptionalInteger(args, "triangle_budget");
    const toleranceStuds = readOptionalFiniteNumber(args, "tolerance_studs");
    const observation: ObservedModelGeometry = {
      expectedDimensions: readVector(args.expected_dimensions, "expected_dimensions"),
      observedBounds: readBounds(args.observed_bounds, "observed_bounds"),
      ...(args.expected_pivot === undefined
        ? {}
        : { expectedPivot: readVector(args.expected_pivot, "expected_pivot") }),
      ...(args.observed_pivot === undefined
        ? {}
        : { observedPivot: readVector(args.observed_pivot, "observed_pivot") }),
      ...(componentBounds === undefined ? {} : { componentBounds }),
      ...(collisionChecks === undefined ? {} : { collisionChecks }),
      ...(args.expected_hierarchy === undefined
        ? {}
        : { expectedHierarchy: readStringArray(args.expected_hierarchy, "expected_hierarchy") }),
      ...(args.observed_hierarchy === undefined
        ? {}
        : { observedHierarchy: readStringArray(args.observed_hierarchy, "observed_hierarchy") }),
      ...(attachmentChecks === undefined ? {} : { attachmentChecks }),
      ...(forbiddenOverlaps === undefined ? {} : { forbiddenOverlaps }),
      ...(expectedGroundY === undefined ? {} : { expectedGroundY }),
      ...(triangleCount === undefined ? {} : { triangleCount }),
      ...(triangleBudget === undefined ? {} : { triangleBudget }),
      ...(args.expected_materials === undefined
        ? {}
        : { expectedMaterials: readStringArray(args.expected_materials, "expected_materials") }),
      ...(args.observed_materials === undefined
        ? {}
        : { observedMaterials: readStringArray(args.observed_materials, "observed_materials") }),
      ...(toleranceStuds === undefined ? {} : { toleranceStuds }),
    };
    const result = validateObservedModelGeometry(observation);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (cause) {
    return errorResult(
      cause instanceof Error ? `Geometry validation failed: ${cause.message}` : "Geometry validation failed.",
    );
  }
}

export function inspectAssetScriptsTool(args: Record<string, unknown>): CallToolResult {
  try {
    if (Object.keys(args).some((key) => key !== "scripts")) {
      throw new TypeError("The asset script inspector received unsupported arguments.");
    }
    if (!Array.isArray(args.scripts) || args.scripts.length < 1 || args.scripts.length > 100) {
      throw new TypeError("scripts must contain between 1 and 100 script records.");
    }
    let totalSourceLength = 0;
    const inspector = new AssetSecurityInspector();
    const reports = args.scripts.map((script, index) => {
      if (
        !isRecord(script) ||
        typeof script.name !== "string" ||
        script.name.trim().length === 0 ||
        script.name.length > 200 ||
        typeof script.source !== "string" ||
        script.source.length > 100000
      ) {
        throw new TypeError(`scripts[${index}] must include a name and source no longer than 100,000 characters.`);
      }
      totalSourceLength += script.source.length;
      if (totalSourceLength > 1_000_000) {
        throw new RangeError("Combined script source is limited to 1,000,000 characters.");
      }
      const inspection = inspector.inspectScriptSource(script.name, script.source);
      return {
        name: script.name,
        scriptCount: inspection.scriptCount,
        hasExecutableCode: inspection.hasExecutableCode,
        heuristicNoHighSeverityPatterns: inspection.safeToUse,
        issues: inspection.issues,
      };
    });
    const issues = reports.flatMap((report) => report.issues);
    const highSeverityCount = issues.filter((issue) => issue.severity === "high").length;
    const result = {
      heuristicOnly: true,
      status:
        highSeverityCount > 0
          ? "high_risk_indicators_found"
          : issues.length > 0
            ? "manual_review_required"
            : reports.every((report) => report.hasExecutableCode)
              ? "no_known_patterns_found"
              : "incomplete_source",
      scriptsScanned: reports.length,
      highSeverityCount,
      manualReviewRequired: issues.length > 0 || reports.some((report) => !report.hasExecutableCode),
      certifiedSafe: false,
      reports,
      note: "A clean heuristic scan is not a safety certification; inspect all returned scripts and asset metadata before use.",
    };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (cause) {
    return errorResult(
      cause instanceof Error ? `Asset script inspection failed: ${cause.message}` : "Asset script inspection failed.",
    );
  }
}
