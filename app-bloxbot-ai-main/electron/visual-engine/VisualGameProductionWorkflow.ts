import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import {
  canAnalyzeVisualPerformance,
  VISUAL_QUALITY_PROFILES,
} from "./VisualPerformanceAnalyzer";
import {
  planVisualProduction,
  VISUAL_PRODUCTION_PLANNING_TOOL_NAME,
} from "./VisualProductionPlanner";
import {
  planVisualScene,
  VISUAL_SCENE_PLANNING_TOOL_NAME,
} from "./VisualScenePlanningTool";
import { planAdvanced3DModel } from "../../src/lib/advanced3DModeling";

export const VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME = "bloxbot_plan_game_production";

export const visualGameProductionWorkflowTool: Tool = {
  name: VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME,
  description:
    "Build one planning-only Roblox game production workflow from the prompt, existing scene planner, production-system planner, and currently discovered Studio/Blender tools. Does not edit Studio, run generation, insert assets, or claim verification.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        minLength: 1,
        maxLength: 4000,
        description: "The Roblox game concept or production request.",
      },
      dimensions: {
        type: "array",
        minItems: 3,
        maxItems: 3,
        items: { type: "number", minimum: 16, maximum: 2048 },
        description: "Optional scene width, height, and length in studs.",
      },
      quality_profile: {
        type: "string",
        enum: [...VISUAL_QUALITY_PROFILES],
        description: "Guidance profile for the generated section; it is not a Roblox platform limit.",
      },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
};

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function readEnvelope(result: CallToolResult): Record<string, unknown> | null {
  if (result.isError === true) return null;
  const text = result.content
    .filter((part): part is Extract<(typeof result.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "planningOnly" in value &&
      value.planningOnly === true
    ) {
      return value;
    }
  } catch {
    return null;
  }
  return null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function planSceneModels(
  scene: unknown,
  tools: readonly Tool[],
): { plans: ReturnType<typeof planAdvanced3DModel>[]; omitted: number } {
  if (!record(scene) || !Array.isArray(scene.assetRequests)) return { plans: [], omitted: 0 };
  const requests = scene.assetRequests.filter(
    (request): request is Record<string, unknown> =>
      record(request) && typeof request.name === "string",
  );
  const bounded = requests.slice(0, 16);
  const plans = bounded.map((request) => {
    const name = request.name as string;
    const prompt = typeof request.prompt === "string" ? request.prompt : name;
    return planAdvanced3DModel({
      name,
      prompt,
      tools,
    });
  });
  return { plans, omitted: Math.max(0, requests.length - bounded.length) };
}

function toolNames(tools: readonly Tool[]): Set<string> {
  return new Set(tools.map((tool) => tool.name));
}

function stage(
  id: string,
  title: string,
  objective: string,
  available: boolean,
  acceptanceChecks: string[],
  approvalRequired = false,
) {
  return {
    id,
    title,
    objective,
    status: available ? "ready_when_requested" : "blocked_by_capability",
    available,
    approvalRequired,
    acceptanceChecks,
  };
}

export function planVisualGameProduction(
  args: Record<string, unknown>,
  studioTools: readonly Tool[],
): CallToolResult {
  const prompt = args.prompt;
  const dimensions = args.dimensions;
  const requestedQualityProfile = args.quality_profile ?? "BALANCED";
  if (typeof prompt !== "string" || prompt.trim().length === 0 || prompt.length > 4000) {
    return errorResult("prompt must be a non-empty string of at most 4000 characters.");
  }
  if (
    Object.keys(args).some((key) => !["prompt", "dimensions", "quality_profile"].includes(key)) ||
    (dimensions !== undefined &&
      (!Array.isArray(dimensions) ||
        dimensions.length !== 3 ||
        dimensions.some(
          (dimension) =>
            typeof dimension !== "number" ||
            !Number.isFinite(dimension) ||
            dimension < 16 ||
            dimension > 2048,
        ))) ||
    typeof requestedQualityProfile !== "string" ||
    !VISUAL_QUALITY_PROFILES.some((profile) => profile === requestedQualityProfile)
  ) {
    return errorResult(
      `Only prompt, optional dimensions [width, height, length], and quality_profile (${VISUAL_QUALITY_PROFILES.join(", ")}) are accepted.`,
    );
  }

  const normalizedPrompt = prompt.trim();
  const sceneArgs = {
    prompt: normalizedPrompt,
    ...(dimensions === undefined ? {} : { dimensions }),
  };
  const scene = readEnvelope(planVisualScene(sceneArgs, studioTools));
  if (!scene || !("scene" in scene)) {
    return errorResult("The scene planner did not return a valid plan; no workflow was produced.");
  }
  const productionEnvelope = readEnvelope(
    planVisualProduction({ prompt: normalizedPrompt }, studioTools),
  );
  if (!productionEnvelope || !("plan" in productionEnvelope)) {
    return errorResult("The visual-system planner did not return a valid plan; no workflow was produced.");
  }

  const names = toolNames(studioTools);
  const qualityProfile =
    VISUAL_QUALITY_PROFILES.find((profile) => profile === requestedQualityProfile) ?? "BALANCED";
  const scenePlan = scene.scene;
  const modeling = planSceneModels(scenePlan, studioTools);
  const productionPlan = productionEnvelope.plan;
  const hasAny = (...candidates: string[]) => candidates.some((name) => names.has(name));
  const performanceProbeAvailable = canAnalyzeVisualPerformance(studioTools);
  const stages = [
    stage(
      "project-inspection",
      "Inspect the existing Roblox project",
      "Confirm the selected Studio instance, place, destination hierarchy, current content, and existing Luau before proposing changes.",
      hasAny("list_roblox_studios") && hasAny("get_studio_state", "search_game_tree", "inspect_instance"),
      ["Confirm the exact target Studio and place.", "Record the existing destination and preserve user content."],
    ),
    stage(
      "architecture-and-style",
      "Create game architecture and visual direction",
      "Use the scene and shared production style plans to separate gameplay logic, environment, characters, UI, sound, and effects.",
      true,
      ["Keep gameplay scripting in the existing Luau workflow.", "Apply one shared style across world, UI, lighting, characters, VFX, and audio."],
    ),
    stage(
      "environment-decomposition",
      "Decompose and section the environment",
      "Use the existing scene plan's sections, dimensions, materials, and asset requests to organize incremental production.",
      true,
      ["Use bounded sections with explicit placement and acceptance checks.", "Do not replace an existing hierarchy or delete user content."],
    ),
    stage(
      "asset-research",
      "Research and inspect existing assets",
      "Search the live catalog before generating replacements and inspect returned metadata, scripts, rig compatibility, and provenance.",
      names.has("search_asset"),
      ["Only use returned asset IDs and metadata.", "Complete safety and license checks before insertion."],
      names.has("insert_asset"),
    ),
    stage(
      "model-analysis",
      "Analyze each 3D model before generation",
      "Use the advanced model planner to compare verified reuse, live Roblox generation, procedural modeling, Blender, and modular assembly for each requested asset.",
      true,
      ["Plan topology, components, materials, dimensions, and pivots before generation.", "Use only discovered schemas and label estimated dimensions as estimates."],
    ),
    stage(
      "asset-generation",
      "Generate missing scene and 3D assets",
      "Use only advertised scene, mesh, procedural, avatar, material, texture, or Blender generation routes that fit the missing asset.",
      hasAny(
        "generate_scene",
        "generate_mesh",
        "generate_procedural_model",
        "generate_avatar",
        "generate_material",
        "generate_texture",
        "bloxbot_generate_blender_asset",
      ),
      ["Prefer suitable existing assets over recreating them.", "Inspect generated output before assembly."],
      true,
    ),
    stage(
      "characters-and-animation",
      "Integrate characters and animation",
      "Validate rig type, Animator availability, asset compatibility, priorities, transitions, and gameplay synchronization.",
      hasAny("generate_avatar", "auto_setup_avatar", "search_asset", "execute_luau"),
      ["Never invent animation IDs or claim an untested track works.", "Use Blender only with discovered tools and an approved export/import path."],
      true,
    ),
    stage(
      "vfx-and-audio",
      "Add bounded VFX and verified audio",
      "Apply the production plan's reusable style-matched profiles, budgets, spatial audio, and cleanup rules.",
      names.has("execute_luau") && names.has("search_asset"),
      ["Verify every asset reference.", "Bound emitters and sounds; clean up transient objects and connections."],
      true,
    ),
    stage(
      "responsive-ui",
      "Build the responsive game UI",
      "Use shared design tokens, scale-first layouts, safe areas, constraints, focus, touch targets, and state feedback.",
      names.has("execute_luau"),
      ["Keep components consistent with the production plan's palette and typography.", "Test desktop, tablet, and narrow/mobile viewport layouts."],
    ),
    stage(
      "gameplay-integration",
      "Integrate and preserve gameplay scripts",
      "Connect visual systems to the existing Luau gameplay architecture without replacing the scripting engine.",
      names.has("execute_luau"),
      ["Review diffs and target paths before script edits.", "Verify script changes in Studio and inspect console output."],
      true,
    ),
    stage(
      "playtest-and-qa",
      "Playtest and inspect visual quality",
      "Test the game, inspect hierarchy/properties, capture screenshots when visual verification matters, and review runtime output.",
      hasAny("start_stop_play") && hasAny("get_console_output", "screen_capture"),
      ["Do not mark unobserved checks as passing.", "Fix confirmed defects and repeat the relevant verification."],
    ),
    stage(
      "performance-review",
      "Measure performance and compare quality profile",
      "Run the read-only performance probe against the generated section; keep measured values separate from heuristic budgets.",
      performanceProbeAvailable,
      ["Report unavailable triangle, draw-call, texture-size, and active-connection metrics as unavailable.", "Do not optimize by removing important visual detail without review."],
    ),
    stage(
      "final-report",
      "Report verified results and limitations",
      "Summarize implemented work, actual tests, verified visual/runtime observations, unavailable tools, and remaining risks.",
      true,
      ["Separate planned, executed, and verified work.", "Never infer success from a successful MCP transport response alone."],
    ),
  ];

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            planningOnly: true,
            executionStarted: false,
            version: 1,
            prompt: normalizedPrompt,
            qualityProfile,
            scene: scenePlan,
            advancedModeling: {
              modelPlans: modeling.plans,
              plannedModelCount: modeling.plans.length,
              omittedModelCount: modeling.omitted,
              instruction:
                "Per-model plans are capability-aware guidance only. The coordinating agent must revalidate current schemas, call asset search, and inspect actual tool results before choosing or reporting execution.",
            },
            visualProduction: productionPlan,
            stages,
            dynamicCapabilities: {
              availableToolNames: studioTools.map((tool) => tool.name),
              missingWorkflowCapabilities: stages
                .filter((item) => !item.available)
                .map(({ id, title }) => ({ id, title })),
              skills: {
                canListSkills: names.has("list_skills"),
                canReadSkill: names.has("skill"),
                instruction:
                  "Only call list_skills and skill when those exact tools are advertised; do not assume any skill exists.",
              },
              specialistDelegation: {
                advertised: names.has("subagent"),
                maxConcurrent: 1,
                instruction:
                  "Delegate one bounded advisory task only when the live tool is advertised; otherwise keep planning in the primary agent.",
              },
            },
            safeguards: [
              "This planner did not inspect the live place, invoke generation tools, import assets, edit Studio/Blender, or run a playtest.",
              "Confirm the selected Studio and destination before changes; use staging and preserve all existing content.",
              "Obtain explicit user approval before inserting assets, changing existing scenes, uploading, publishing, or making persistent changes.",
              "Use only the current tools/list schemas; missing or unsupported tools are blockers, not permission to invent APIs.",
            ],
            limitations: [
              "The quality profile supplies section-level heuristics, not Roblox platform guarantees.",
              "Scene and system plans are recommendations; no asset license, runtime result, or visual quality is implied.",
            ],
          },
          null,
          2,
        ),
      },
    ],
  };
}

export { VISUAL_SCENE_PLANNING_TOOL_NAME, VISUAL_PRODUCTION_PLANNING_TOOL_NAME };
