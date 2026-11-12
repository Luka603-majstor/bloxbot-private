import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";

import {
  planVisualGameProduction,
  VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME,
} from "../../electron/visual-engine/VisualGameProductionWorkflow";

function tool(name: string): Tool {
  return {
    name,
    description: `${name} capability`,
    inputSchema:
      name === "execute_luau"
        ? {
            type: "object",
            properties: {
              studio_id: { type: "string" },
              datamodel_type: { type: "string", enum: ["Edit"] },
              code: { type: "string" },
            },
            required: ["studio_id", "datamodel_type", "code"],
          }
        : { type: "object", properties: {} },
  };
}

function parsePlan(result: ReturnType<typeof planVisualGameProduction>) {
  const content = result.content.find((part) => part.type === "text");
  if (!content || content.type !== "text") throw new Error("Missing workflow plan.");
  return JSON.parse(content.text) as {
    planningOnly: boolean;
    executionStarted: boolean;
    qualityProfile: string;
    visualProduction: { capabilities: { blenderTools: string[] } };
    stages: Array<{ id: string; available: boolean }>;
    advancedModeling: {
      modelPlans: Array<{
        planningOnly: boolean;
        selectedStrategy: string | null;
        validation: { status: string; actualGeometryInspected: boolean };
      }>;
      plannedModelCount: number;
      omittedModelCount: number;
    };
    dynamicCapabilities: {
      availableToolNames: string[];
      skills: { canListSkills: boolean; canReadSkill: boolean };
      specialistDelegation: { advertised: boolean; maxConcurrent: number };
    };
  };
}

describe("unified visual game production workflow", () => {
  it("composes scene and visual-system plans using only discovered capabilities", () => {
    const advertised = [
      tool("list_roblox_studios"),
      tool("get_studio_state"),
      tool("search_asset"),
      tool("insert_asset"),
      tool("generate_scene"),
      tool("execute_luau"),
      tool("start_stop_play"),
      tool("screen_capture"),
      tool("get_console_output"),
      tool("list_skills"),
      tool("subagent"),
      tool("bloxbot_blender__get_scene_info"),
    ];
    const plan = parsePlan(
      planVisualGameProduction(
        {
          prompt: "A European city game with shops, NPCs, rain, music and mobile controls.",
          quality_profile: "HIGH",
          dimensions: [96, 64, 128],
        },
        advertised,
      ),
    );

    expect(plan).toMatchObject({
      planningOnly: true,
      executionStarted: false,
      qualityProfile: "HIGH",
      visualProduction: {
        capabilities: { blenderTools: ["bloxbot_blender__get_scene_info"] },
      },
      dynamicCapabilities: {
        skills: { canListSkills: true, canReadSkill: false },
        specialistDelegation: { advertised: true, maxConcurrent: 1 },
      },
    });
    expect(plan.stages.map((stage) => stage.id)).toEqual([
      "project-inspection",
      "architecture-and-style",
      "environment-decomposition",
      "asset-research",
      "model-analysis",
      "asset-generation",
      "characters-and-animation",
      "vfx-and-audio",
      "responsive-ui",
      "gameplay-integration",
      "playtest-and-qa",
      "performance-review",
      "final-report",
    ]);
    expect(plan.stages.find((stage) => stage.id === "performance-review")?.available).toBe(true);
    expect(plan.dynamicCapabilities.availableToolNames).toEqual(advertised.map(({ name }) => name));
    expect(plan.advancedModeling.plannedModelCount).toBeGreaterThan(0);
    expect(plan.advancedModeling.modelPlans[0]).toMatchObject({
      planningOnly: true,
      validation: { status: "not_inspected", actualGeometryInspected: false },
    });
  });

  it("reports unavailable work instead of inventing tools and rejects invalid requests", () => {
    const plan = parsePlan(
      planVisualGameProduction({ prompt: "A small forest game" }, [tool("search_asset")]),
    );
    expect(plan.stages.find((stage) => stage.id === "asset-research")?.available).toBe(true);
    expect(plan.stages.find((stage) => stage.id === "playtest-and-qa")?.available).toBe(false);
    expect(plan.visualProduction.capabilities.blenderTools).toEqual([]);

    expect(
      planVisualGameProduction({ prompt: "A forest", quality_profile: "EXTREME" }, []),
    ).toMatchObject({ isError: true });
    expect(
      planVisualGameProduction({ prompt: "A forest", dimensions: [10, 64, 64] }, []),
    ).toMatchObject({ isError: true });
    expect(VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME).toBe("bloxbot_plan_game_production");
  });
});
