import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";

import {
  ADVANCED_3D_MODELING_TOOL_NAME,
  ASSET_SCRIPT_INSPECTION_TOOL_NAME,
  advanced3DModelingTool,
  assetScriptInspectionTool,
  inspectAssetScriptsTool,
  MODEL_GEOMETRY_VALIDATION_TOOL_NAME,
  planAdvanced3DModelTool,
  validateModelGeometryTool,
} from "../../electron/visual-engine/Advanced3DModelingTool";

function tool(name: string, inputSchema: unknown = { type: "object", properties: {} }): Tool {
  return { name, description: name, inputSchema };
}

function parseResult(result: ReturnType<typeof planAdvanced3DModelTool>) {
  const text = result.content.find((part) => part.type === "text");
  if (!text || text.type !== "text") throw new Error("Missing model plan.");
  return JSON.parse(text.text) as {
    planningOnly: boolean;
    executionStarted: boolean;
    selectedTools: string[];
    capabilities: { availableToolNames: string[] };
    validation: { status: string };
    legacyAssetDecision: { strategy: string; recommendedTool: string };
    assembly: { tasks: Array<{ id: string; dependencies: string[]; toolCandidates: string[] }> };
  };
}

describe("advanced 3D modeling MCP planner", () => {
  it("uses only schema-valid discovered capabilities and preserves the legacy asset decision", () => {
    const result = parseResult(
      planAdvanced3DModelTool(
        {
          prompt: "Custom European building",
          category: "building",
          asset_reuse: "avoid",
          geometry_quality: "high",
        },
        [
          tool("search_asset"),
          tool("generate_mesh", {
            type: "object",
            properties: { prompt: { type: "string" } },
          }),
          tool("bloxbot_blender__execute_blender_code"),
          tool("bloxbot_blender__get_scene_info"),
          tool("generate_scene", { type: "array", items: { type: "string" } }),
        ],
      ),
    );

    expect(advanced3DModelingTool.name).toBe(ADVANCED_3D_MODELING_TOOL_NAME);
    expect(result).toMatchObject({
      planningOnly: true,
      executionStarted: false,
      validation: { status: "not_inspected" },
      legacyAssetDecision: { strategy: "strategy_c_blender", recommendedTool: "blender_bridge" },
    });
    expect(result.capabilities.availableToolNames).toEqual(
      expect.arrayContaining([
        "search_asset",
        "generate_mesh",
        "bloxbot_blender__execute_blender_code",
      ]),
    );
    expect(result.capabilities.availableToolNames).not.toContain("generate_scene");
  });

  it("rejects malformed requests and never infers an unavailable tool", () => {
    expect(planAdvanced3DModelTool({ prompt: " " }, [])).toMatchObject({ isError: true });
    expect(
      planAdvanced3DModelTool({ prompt: "A tree", dimensions: [1, Number.NaN, 1] }, []),
    ).toMatchObject({ isError: true });
    expect(
      planAdvanced3DModelTool({ prompt: "A tree", reference_image_usage: "yes" }, [
        tool("generate_mesh"),
      ]),
    ).toMatchObject({ isError: true });

    const result = parseResult(
      planAdvanced3DModelTool({ prompt: "A detailed oak tree" }, [
        tool("generate_mesh", { type: "array", items: { type: "string" } }),
      ]),
    );
    expect(result.selectedTools).toEqual([]);
    expect(result.capabilities.availableToolNames).toEqual([]);
    expect(result.validation.status).toBe("not_inspected");
  });

  it("exposes a measurement validator that preserves its evidence limitation", () => {
    const result = validateModelGeometryTool({
      expected_dimensions: [4, 4, 4],
      observed_bounds: { min: [-2, 0, -2], max: [2, 4, 2] },
      expected_pivot: [0, 0, 0],
      observed_pivot: [0, 0, 0],
      expected_ground_y: 0,
      expected_materials: ["brick"],
      observed_materials: ["brick"],
      component_bounds: [{ id: "body", bounds: { min: [-2, 0, -2], max: [2, 4, 2] } }],
      collision_checks: [
        {
          component_id: "body",
          expected: { can_collide: true, can_touch: true, can_query: true },
          observed: { can_collide: true, can_touch: true, can_query: true },
        },
      ],
      expected_hierarchy: ["Workspace.Model", "Workspace.Model.Body"],
      observed_hierarchy: ["Workspace.Model", "Workspace.Model.Body"],
      attachment_checks: [],
      forbidden_overlaps: [],
      triangle_count: 100,
      triangle_budget: 200,
    });
    expect(MODEL_GEOMETRY_VALIDATION_TOOL_NAME).toBe("bloxbot_validate_model_geometry");
    expect(result.isError).not.toBe(true);
    const text = result.content.find((part) => part.type === "text");
    if (!text || text.type !== "text") throw new Error("Missing geometry validation output.");
    expect(JSON.parse(text.text)).toMatchObject({
      status: "passed",
      productionReadiness: "blocked_visual_review",
      visualInspection: "not_performed",
      visualInspectionRequired: true,
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "pivot", status: "passed" }),
        expect.objectContaining({ id: "collision", status: "passed" }),
        expect.objectContaining({ id: "hierarchy", status: "passed" }),
        expect.objectContaining({ id: "triangle-budget", status: "passed" }),
      ]),
    });
    const incomplete = validateModelGeometryTool({
      expected_dimensions: [4, 4, 4],
      observed_bounds: { min: [-2, 0, -2], max: [2, 4, 2] },
    });
    const incompleteText = incomplete.content.find((part) => part.type === "text");
    if (!incompleteText || incompleteText.type !== "text") {
      throw new Error("The incomplete geometry validator returned no report.");
    }
    expect(JSON.parse(incompleteText.text)).toMatchObject({
      status: "incomplete",
      productionReadiness: "blocked_visual_review",
    });
    expect(
      validateModelGeometryTool({ expected_dimensions: [1, 1, 1], observed_bounds: {} }),
    ).toMatchObject({ isError: true });
  });

  it("adds a heuristic script review dependency before importing reused assets", () => {
    const plan = parseResult(
      planAdvanced3DModelTool({ prompt: "A modern apartment building", asset_reuse: "prefer" }, [
        tool("search_asset"),
        tool("generate_mesh"),
        tool("insert_asset"),
      ]),
    );
    const tasks = plan.assembly.tasks;
    expect(ASSET_SCRIPT_INSPECTION_TOOL_NAME).toBe("bloxbot_inspect_asset_scripts");
    expect(assetScriptInspectionTool.name).toBe(ASSET_SCRIPT_INSPECTION_TOOL_NAME);
    expect(tasks.find((task) => task.id === "asset-script-review")?.toolCandidates).toContain(
      ASSET_SCRIPT_INSPECTION_TOOL_NAME,
    );
    expect(tasks.find((task) => task.id === "roblox-import")?.dependencies).toContain(
      "asset-script-review",
    );
  });

  it("reports known suspicious patterns without executing or certifying scripts", () => {
    const result = inspectAssetScriptsTool({
      scripts: [
        { name: "Model/Script", source: "loadstring(game:HttpGet(url))()" },
        { name: "Model/Empty", source: "" },
      ],
    });
    expect(result.isError).not.toBe(true);
    const text = result.content.find((part) => part.type === "text");
    if (!text || text.type !== "text") throw new Error("Missing script inspection report.");
    expect(JSON.parse(text.text)).toMatchObject({
      heuristicOnly: true,
      status: "high_risk_indicators_found",
      highSeverityCount: 1,
      manualReviewRequired: true,
      certifiedSafe: false,
    });
    expect(
      inspectAssetScriptsTool({ scripts: [{ name: "large", source: "x".repeat(1000001) }] }),
    ).toMatchObject({ isError: true });
  });
});
