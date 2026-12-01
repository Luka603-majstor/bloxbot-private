import { describe, expect, it } from "vitest";

import {
  buildModelingDependencyGraph,
  getModelingTaskReadiness,
  type ModelingTask,
  planAdvanced3DModel,
  validateObservedModelGeometry,
} from "../lib/advanced3DModeling";

function tool(name: string, inputSchema: unknown = { type: "object", properties: {} }) {
  return { name, inputSchema };
}

describe("advanced 3D modeling planner", () => {
  it("scores a component assembly from only advertised reusable and geometry tools", () => {
    const plan = planAdvanced3DModel({
      name: "European apartment",
      prompt:
        "Detailed European apartment building with balconies, glass windows, and roof modules",
      tools: [
        tool("search_asset"),
        tool("insert_asset"),
        tool("generate_mesh", {
          type: "object",
          properties: { prompt: { type: "string" }, reference_images: { type: "array" } },
        }),
        tool("bloxbot_blender__execute_blender_code"),
        tool("bloxbot_blender__get_scene_info"),
      ],
      preferences: { assetReuse: "balanced", geometryQuality: "high" },
    });

    expect(plan.selectedStrategy).toBe("modular_asset_assembly");
    expect(
      plan.strategyCandidates.find((candidate) => candidate.strategy === "blender_modeling"),
    ).toMatchObject({ available: true, tools: ["bloxbot_blender__execute_blender_code"] });
    expect(plan.model.category).toBe("building");
    expect(plan.model.separateMeshComponents).toBe(true);
    expect(plan.assembly.components.map((component) => component.id)).toEqual(
      expect.arrayContaining(["foundation", "body", "windows", "entrance", "roof"]),
    );
    expect(
      plan.assembly.components.find((component) => component.id === "windows")?.instancePositions
        ?.length,
    ).toBeGreaterThan(2);
    expect(plan.referenceImageUsage.supportedInput).toEqual({
      argument: "reference_images",
      multiple: true,
      acceptsUrls: false,
    });
    expect(plan.validation).toMatchObject({
      status: "not_inspected",
      actualGeometryInspected: false,
    });
  });

  it("prefers checksum-verified local assets but keeps catalog search conditional", () => {
    const entry = {
      id: "verified-chair",
      name: "Oak Chair",
      category: "furniture" as const,
      description: "A compact oak chair",
      tags: ["chair", "oak"],
      source: "bloxbot_builtin" as const,
      license: {
        type: "CC0" as const,
        author: "BloxBot",
        sourceUrl: "https://example.invalid/asset",
        commercialUseAllowed: true,
        attributionRequired: false,
      },
      fileFormat: "glb" as const,
      fileSizeBytes: 1200,
      sha256: "a".repeat(64),
      dimensionsStuds: [4, 5, 4] as [number, number, number],
      triangleCount: 900,
    };
    const plan = planAdvanced3DModel({
      name: "Oak Chair",
      prompt: "A wooden chair",
      tools: [tool("generate_mesh")],
      libraryEntries: [entry],
    });

    expect(plan.selectedStrategy).toBe("existing_asset_reuse");
    expect(plan.strategyCandidates[0]?.assetIds).toEqual(["verified-chair"]);
    expect(plan.strategyCandidates[0]?.tools).toEqual([]);
    expect(plan.assetSearch).toMatchObject({
      performed: false,
      localMatches: [{ id: "verified-chair", licenseType: "CC0" }],
    });
  });

  it("does not use simple Roblox geometry for visual objects or unavailable routes", () => {
    const visualPlan = planAdvanced3DModel({
      name: "Tree",
      prompt: "A detailed oak tree",
      tools: [tool("execute_luau")],
    });
    expect(visualPlan.selectedStrategy).toBeNull();
    expect(
      visualPlan.strategyCandidates.find(
        (candidate) => candidate.strategy === "simple_roblox_geometry",
      ),
    ).toMatchObject({ available: false, score: 0 });

    const technicalPlan = planAdvanced3DModel({
      name: "Collision volume",
      prompt: "Invisible collision box",
      category: "technical_part",
      tools: [tool("execute_luau")],
    });
    expect(technicalPlan.selectedStrategy).toBe("simple_roblox_geometry");
  });

  it("does not infer Blender modeling from inspection-only tools", () => {
    const plan = planAdvanced3DModel({
      name: "Custom prop",
      prompt: "A detailed custom prop",
      tools: [tool("bloxbot_blender__get_scene_info")],
    });
    expect(
      plan.strategyCandidates.find((candidate) => candidate.strategy === "blender_modeling"),
    ).toMatchObject({ available: false, tools: [] });
    expect(plan.capabilities.blenderModelingTool).toBeNull();
  });

  it("caps refinement and blocks dependency descendants after a generation failure", () => {
    const plan = planAdvanced3DModel({
      name: "Vehicle",
      prompt: "A vehicle",
      tools: [tool("generate_mesh")],
      preferences: { iterationLimit: 99 },
    });
    expect(plan.assembly.maximumRefinementIterations).toBe(3);

    const readiness = getModelingTaskReadiness(
      plan.assembly.tasks,
      ["analyze", "asset-search"],
      ["model-geometry"],
    );
    expect(readiness.failedTaskIds).toContain("model-geometry");
    expect(readiness.blockedTaskIds).toContain("uv-materials");
    expect(readiness.blockedTaskIds).toContain("assembly");
    expect(readiness.readyTaskIds).not.toContain("roblox-import");
  });

  it("rejects cyclic modeling dependencies rather than returning an execution order", () => {
    const task = (id: string, dependencies: string[]): ModelingTask => ({
      id,
      title: id,
      purpose: id,
      dependencies,
      toolCandidates: [],
      resource: "planning",
      approvalRequired: false,
      condition: "test",
      status: "planned",
    });
    expect(
      buildModelingDependencyGraph([
        task("geometry", ["assembly"]),
        task("assembly", ["geometry"]),
      ]),
    ).toEqual({ valid: false, order: [], batches: [] });
  });

  it("validates supplied bounds and material observations without claiming visual inspection", () => {
    const report = validateObservedModelGeometry({
      expectedDimensions: [10, 8, 6],
      observedBounds: { min: [-5, 0, -3], max: [5, 8, 3] },
      componentBounds: [
        { id: "body", bounds: { min: [-4, 0, -2], max: [4, 7, 2] } },
        { id: "trim", bounds: { min: [-3, 1, -1], max: [-2, 2, 1] } },
        { id: "floating-detail", bounds: { min: [6, 1, 0], max: [7, 2, 1] } },
      ],
      attachmentChecks: [{ parentId: "body", childId: "floating-detail", maximumDistance: 0.1 }],
      forbiddenOverlaps: [{ firstId: "body", secondId: "trim" }],
      expectedGroundY: 0,
      expectedMaterials: ["glass", "stone"],
      observedMaterials: ["glass"],
      triangleCount: 9000,
      triangleBudget: 8000,
    });

    expect(report).toMatchObject({
      status: "needs_refinement",
      productionReadiness: "blocked_visual_review",
      measuredDimensions: [10, 8, 6],
      visualInspection: "not_performed",
      visualInspectionRequired: true,
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "dimensions", status: "passed" }),
        expect.objectContaining({ id: "component-bounds", status: "failed" }),
        expect.objectContaining({ id: "attachments", status: "failed" }),
        expect.objectContaining({ id: "forbidden-overlap", status: "failed" }),
        expect.objectContaining({ id: "materials", status: "failed" }),
      ]),
    });
    expect(report.triangleBudgetWarning).toContain("exceeds the supplied heuristic budget");
    expect(report.evidenceCaveat).toContain("caller-provided");
  });
});
