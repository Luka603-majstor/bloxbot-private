import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";

import {
  createVisualProductionPlan,
  planVisualProduction,
} from "../../electron/visual-engine/VisualProductionPlanner";

function tool(name: string): Tool {
  return {
    name,
    description: `${name} capability`,
    inputSchema: { type: "object", properties: {} },
  };
}

describe("visual production planner", () => {
  it("plans a consistent multi-platform style and bounds specialist concurrency", () => {
    const plan = createVisualProductionPlan(
      "A realistic European city game with NPCs, rain, shop interiors, quests, and mobile controls.",
      undefined,
      ["desktop", "mobile"],
      [tool("search_asset"), tool("insert_asset"), tool("execute_luau"), tool("start_stop_play")],
    );

    expect(plan.style.id).toBe("european");
    expect(plan.platforms).toEqual(["desktop", "mobile"]);
    expect(plan.ui?.tokens.palette).toEqual(plan.style.palette);
    expect(plan.ui?.components.map((component) => component.name)).toEqual(
      expect.arrayContaining([
        "Main menu",
        "Gameplay HUD",
        "Shop",
        "Quest panel",
        "Mobile controls",
      ]),
    );
    expect(plan.specialistWorkflow.maxConcurrent).toBe(1);
    expect(plan.specialistWorkflow.tasks.map((task) => task.agentId)).toEqual(
      expect.arrayContaining([
        "world-ai",
        "character-ai",
        "animation-ai",
        "vfx-ai",
        "audio-ai",
        "ui-ai",
      ]),
    );
    expect(plan.capabilities).toMatchObject({
      assetSearch: true,
      assetInsertion: true,
      luauExecution: true,
      playtest: true,
      consoleInspection: false,
    });
  });

  it("never fabricates animation, effect, or sound asset IDs", () => {
    const plan = createVisualProductionPlan(
      "Animate an R15 citizen walking through a rainy forest with interactive collectibles.",
    );

    expect(plan.animation?.targets).toContain("npc");
    expect(plan.animation?.actions.length).toBeGreaterThan(0);
    expect(plan.animation?.actions.every((action) => action.assetId === null)).toBe(true);
    expect(plan.animation?.rigValidation.join(" ")).toContain("Humanoid.RigType");
    expect(plan.vfx?.profiles.some((profile) => profile.name === "rain")).toBe(true);
    expect(plan.vfx?.profiles.every((profile) => profile.textureAssetId === null)).toBe(true);
    expect(plan.vfx?.budgets.maximumConcurrentEmitters).toBeGreaterThan(0);
    expect(plan.audio?.profiles.every((profile) => profile.assetId === null)).toBe(true);
    expect(plan.audio?.profiles.every((profile) => profile.licenseCheckRequired)).toBe(true);
  });

  it("reports Blender tools only when discovered and does not infer export capability", () => {
    const plan = createVisualProductionPlan(
      "Create a cinematic character animation.",
      undefined,
      undefined,
      [tool("bloxbot_blender__get_scene_info"), tool("bloxbot_blender__execute_blender_code")],
    );

    expect(plan.capabilities.blenderTools).toEqual([
      "bloxbot_blender__get_scene_info",
      "bloxbot_blender__execute_blender_code",
    ]);
    expect(plan.capabilities.blenderAnimationTools).toEqual([]);
    expect(plan.capabilities.blenderExportTools).toEqual([]);
    expect(plan.animation?.blender.guidance).toContain("no animation/rig tool is advertised");
  });

  it("rejects malformed or unsupported planning requests without making changes", () => {
    expect(planVisualProduction({ prompt: " " }, [])).toMatchObject({ isError: true });
    expect(
      planVisualProduction({ prompt: "Polish the game", systems: ["animation", "animation"] }, []),
    ).toMatchObject({ isError: true });
    expect(planVisualProduction({ prompt: "Polish the game", unexpected: true }, [])).toMatchObject(
      { isError: true },
    );
  });
});
