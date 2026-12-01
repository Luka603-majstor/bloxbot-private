const webcrypto = globalThis.crypto;

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { AssetDecisionEngine } from "../../electron/visual-engine/decision/AssetDecisionEngine";
import { AssetSecurityInspector } from "../../electron/visual-engine/decision/AssetSecurityInspector";
import { GenerationJobManager } from "../../electron/visual-engine/jobs/GenerationJobManager";
import {
  checkToolPermission,
  isPermissionError,
  sanitizeArgumentsForLogging,
} from "../../electron/visual-engine/mcp/RobloxPermissions";
import { RobloxStudioSessionManager } from "../../electron/visual-engine/mcp/RobloxStudioSessionManager";
import { RobloxCapabilityRegistry } from "../../electron/visual-engine/mcp/RobloxToolRegistry";
import { validateToolArguments } from "../../electron/visual-engine/mcp/RobloxToolSchemas";
import { planVisualScene } from "../../electron/visual-engine/VisualScenePlanningTool";
import {
  DEFAULT_LIBRARY_INDEX,
  detectPromptCategory,
  enhanceVisualPrompt,
  generateControlledVariations,
  type LibraryAssetEntry,
  SmartAssetLibrary,
  VisualScenePlanner,
  validateBuildingComposition,
  validateEnvironmentComposition,
} from "../lib/visualEngine";

describe("VisualScenePlanner", () => {
  const planner = new VisualScenePlanner();

  it("transforms a natural language prompt into a structured VisualScenePlan", () => {
    const plan = planner.planScene(
      "Realistic European cobblestone street with brick apartments and cafe",
      {
        realismLevel: "photorealistic",
      },
    );

    expect(plan.title).toBeDefined();
    expect(plan.primaryAssetType).toBe("complete_scene");
    expect(plan.realismLevel).toBe("photorealistic");
    expect(plan.dimensions.size).toEqual([256, 128, 256]);
    expect(plan.environment.architecturalStyle).toBe("European Traditional");
    expect(plan.environment.roadsAndPathways.hasRoads).toBe(true);
    expect(plan.environment.roadsAndPathways.hasCurbs).toBe(true);
    expect(plan.environment.roadsAndPathways.hasSidewalks).toBe(true);
    expect(plan.buildings.length).toBeGreaterThan(0);
    expect(plan.buildings[0].exteriorMaterials.length).toBeGreaterThanOrEqual(2);
    expect(plan.qualityReport.overallScore).toBeGreaterThanOrEqual(70);
  });

  it("distinguishes between complete scenes and specific asset requests", () => {
    const plan = planner.planScene("A tranquil forest with oak trees and a stream");
    expect(plan.environment.vegetation.density).toBe("dense");
    expect(plan.environment.vegetation.treeVarieties.length).toBeGreaterThan(1);
    expect(plan.primaryAssetType).toBe("complete_scene");
    expect(plan.buildings).toHaveLength(0);
    expect(plan.environment.roadsAndPathways.hasRoads).toBe(false);
    expect(plan.assetRequests.some((r) => r.category === "nature")).toBe(true);
  });

  it("plans a standalone building without adding unrelated scene assets", () => {
    const plan = planner.planScene("A realistic European house");
    expect(plan.primaryAssetType).toBe("building");
    expect(plan.assetRequests.map((request) => request.assetType)).toEqual(["building"]);
    expect(plan.sections).toHaveLength(1);
  });

  it("distinguishes modular components and animations from buildings and characters", () => {
    expect(planner.planScene("A modular wall segment").primaryAssetType).toBe("modular_component");
    expect(planner.planScene("An NPC character walk cycle animation").primaryAssetType).toBe(
      "animation",
    );
  });

  it("plans an interior as a scene without adding an unrelated building shell", () => {
    const plan = planner.planScene("A modern apartment living room interior");
    expect(plan.primaryAssetType).toBe("complete_scene");
    expect(plan.buildings).toHaveLength(0);
    expect(plan.assetRequests).toHaveLength(1);
    expect(plan.assetRequests[0].category).toBe("interiors");
  });
});

describe("VisualScenePlanningTool", () => {
  it("returns resolved asset requests without assuming unavailable tools", () => {
    const result = planVisualScene({ prompt: "A quiet forest with varied oak trees" }, []);
    const content = result.content[0];
    expect(content?.type).toBe("text");
    if (content?.type !== "text") throw new Error("Expected a text planning result.");

    const payload = JSON.parse(content.text);
    expect(payload.planningOnly).toBe(true);
    expect(payload.scene.assetRequests.length).toBeGreaterThan(0);
    expect(
      payload.scene.assetRequests.every(
        (request: { strategy: string }) => request.strategy === "strategy_unavailable",
      ),
    ).toBe(true);
    expect(payload.scene.assetRequests[0].selectedToolOrSource).toBeUndefined();
  });
});

describe("VisualPromptIntelligence", () => {
  it("detects prompt categories accurately", () => {
    expect(detectPromptCategory("Gothic cathedral with stained glass")).toBe("architecture");
    expect(detectPromptCategory("Electric sports car with alloy wheels")).toBe("vehicles");
    expect(detectPromptCategory("Pine forest with fallen logs")).toBe("nature");
    expect(detectPromptCategory("Downtown street with sidewalks")).toBe("urban");
    expect(detectPromptCategory("Wooden dining chair and table")).toBe("props");
    expect(detectPromptCategory("Modern luxury apartment living room")).toBe("interiors");
  });

  it("enhances a simple prompt into a comprehensive Roblox-constrained prompt", () => {
    const enhanced = enhanceVisualPrompt("Cozy bakery shop");
    expect(enhanced.enhancedPrompt).toContain("proportions");
    expect(enhanced.enhancedPrompt).toContain("foundation");
    expect(enhanced.negativePrompt).toBeDefined();
    expect(enhanced.robloxBudgets.maxRecommendedTriangles).toBeGreaterThan(0);
  });

  it("keeps the user request, scale source, and required components explicit", () => {
    const enhanced = enhanceVisualPrompt("Small blue bakery with a side entrance", "architecture", {
      dimensionsStuds: [12, 8, 10],
      dimensionSource: "user",
      components: [{ name: "Entrance", purpose: "side access" }],
    });

    expect(enhanced.enhancedPrompt).toContain(
      "USER REQUEST — preserve this subject and intent without adding unrelated objects: Small blue bakery with a side entrance",
    );
    expect(enhanced.enhancedPrompt).toContain("12 x 8 x 10 Roblox studs (user");
    expect(enhanced.enhancedPrompt).toContain("Entrance (side access)");
    expect(enhanced.enhancedPrompt).toContain("do not invent text, branding");
  });
});

describe("RealisticEnvironmentRules", () => {
  it("generates controlled variations with non-repetitive rotations and scale jitter", () => {
    const variations = generateControlledVariations(10, 20, 12345);
    expect(variations).toHaveLength(10);

    const rotations = new Set(variations.map((v) => v.rotationYDegrees));
    // Verify rotations are varied, not all pointing the same direction
    expect(rotations.size).toBeGreaterThan(7);

    // Verify scales jitter between 0.85 and 1.35
    for (const v of variations) {
      expect(v.scaleMultiplier[0]).toBeGreaterThanOrEqual(0.8);
      expect(v.scaleMultiplier[0]).toBeLessThanOrEqual(1.4);
    }
  });

  it("validates building composition rules", () => {
    const valid = validateBuildingComposition({
      id: "b1",
      name: "Good Building",
      architecturalStyle: "Modern",
      footprint: [40, 40],
      stories: 2,
      heightStuds: 26,
      foundationType: "concrete_slab",
      structuralElements: {
        hasExteriorTrim: true,
        hasBalconies: false,
        hasGutters: true,
        hasACUnits: false,
        windowFrameStyle: "Steel",
        roofStyle: "flat_parapet",
        entranceStyle: "Glass sliding door",
      },
      exteriorMaterials: [
        { id: "m1", name: "Concrete", baseColor: "#aaa", roughness: 0.8, metalness: 0 },
        { id: "m2", name: "Glass", baseColor: "#333", roughness: 0.1, metalness: 0.1 },
      ],
      interiorAccessible: true,
      lightingFixtures: ["Sconce"],
    });
    expect(valid.realistic).toBe(true);

    const disproportional = validateBuildingComposition({
      id: "b2",
      name: "Bad Building",
      architecturalStyle: "Modern",
      footprint: [40, 40],
      stories: 1,
      heightStuds: 60, // 60 studs for 1 story is unrealistic
      foundationType: "concrete_slab",
      structuralElements: {
        hasExteriorTrim: false,
        hasBalconies: false,
        hasGutters: false,
        hasACUnits: false,
        windowFrameStyle: "None",
        roofStyle: "flat_parapet",
        entranceStyle: "Door",
      },
      exteriorMaterials: [
        { id: "m1", name: "Concrete", baseColor: "#aaa", roughness: 0.8, metalness: 0 },
      ],
      interiorAccessible: false,
      lightingFixtures: [],
    });
    expect(disproportional.realistic).toBe(false);
    expect(disproportional.issues.length).toBeGreaterThanOrEqual(2);
  });

  it("validates environment composition rules", () => {
    const valid = validateEnvironmentComposition({
      geographicalSetting: "Urban",
      architecturalStyle: "Modern",
      timeOfDay: "midday",
      weather: "clear",
      atmosphere: {
        fogDensity: 0.01,
        fogColor: "#fff",
        haze: 0.1,
        ambientColor: "#888",
        outdoorAmbientColor: "#aaa",
        brightness: 2.0,
        shadowSoftness: 0.3,
      },
      terrain: {
        biome: "City",
        elevationVariation: 5,
        hasWaterBody: false,
        baseMaterial: "Asphalt",
      },
      vegetation: {
        biome: "City",
        density: "moderate",
        treeVarieties: ["Oak", "Birch"],
        groundCover: ["Grass"],
        heightVariation: [0.9, 1.2],
      },
      roadsAndPathways: {
        hasRoads: true,
        surfaceType: "asphalt",
        hasCurbs: true,
        hasSidewalks: true,
        hasRoadMarkings: true,
        hasCrossings: true,
      },
    });
    expect(valid.realistic).toBe(true);
  });
});

describe("AssetDecisionEngine", () => {
  const engine = new AssetDecisionEngine();

  function makeContext(options: { usableTools?: string[]; blenderAvailable?: boolean }) {
    const registry = new RobloxCapabilityRegistry("roblox-studio");
    const tools: Tool[] = (options.usableTools ?? []).map((name) => ({
      name,
      description: `${name} tool`,
      inputSchema: {
        type: "object",
        properties: { studio_id: { type: "string" } },
        required: ["studio_id"],
      },
    }));
    registry.registerAdvertisedTools(tools);

    return {
      registry,
      blenderAvailable: options.blenderAvailable ?? false,
      blenderVersion: options.blenderAvailable ? "4.2.0" : null,
      assetManagerRunning: true,
    };
  }

  it("routes complete scene requests to generate_scene when available (Strategy B)", () => {
    const ctx = makeContext({ usableTools: ["generate_scene"] });
    const decision = engine.decideStrategy(
      {
        name: "Urban Street",
        assetType: "complete_scene",
        prompt: "city street",
        category: "urban",
      },
      ctx,
    );
    expect(decision.strategy).toBe("strategy_b_ai_generation");
    expect(decision.recommendedTool).toBe("generate_scene");
  });

  it("reports no verified strategy when no compatible generation tool is advertised", () => {
    const ctx = makeContext({ usableTools: ["script_read"] });
    const decision = engine.decideStrategy(
      {
        name: "Urban Street",
        assetType: "complete_scene",
        prompt: "city street",
        category: "urban",
      },
      ctx,
    );
    expect(decision.strategy).toBe("strategy_unavailable");
    expect(decision.recommendedTool).toBe("unavailable");
    expect(
      decision.candidates.find((candidate) => candidate.strategy === "strategy_d_modular")
        ?.reachable,
    ).toBe(false);
  });

  it("does not treat Luau execution as a visual asset-generation fallback", () => {
    const ctx = makeContext({ usableTools: ["execute_luau"] });
    const decision = engine.decideStrategy(
      {
        name: "Urban Street",
        assetType: "complete_scene",
        prompt: "city street",
        category: "urban",
      },
      ctx,
    );
    expect(decision.strategy).toBe("strategy_unavailable");
    expect(decision.recommendedTool).toBe("unavailable");
    expect(decision.reason).toContain("Do not construct this visual asset from primitive Parts");
  });

  it("does not route character creation to the unrelated avatar setup tool", () => {
    const ctx = makeContext({ usableTools: ["auto_setup_avatar"] });
    const decision = engine.decideStrategy(
      {
        name: "Explorer",
        assetType: "character",
        prompt: "A hiking NPC",
        category: "characters",
      },
      ctx,
    );
    expect(decision.strategy).toBe("strategy_unavailable");
  });

  it("routes common props and nature to Strategy A (search_asset) to avoid primitive part spam", () => {
    const ctx = makeContext({ usableTools: ["search_asset", "generate_mesh"] });
    const decision = engine.decideStrategy(
      {
        name: "Oak Tree",
        assetType: "individual_3d_asset",
        prompt: "realistic oak tree",
        category: "nature",
      },
      ctx,
    );
    expect(decision.strategy).toBe("strategy_a_search");
    expect(decision.recommendedTool).toBe("search_asset");
    expect(decision.requiresSafetyInspection).toBe(true);
  });

  it("routes custom vehicle geometry to Blender (Strategy C) when Blender is connected", () => {
    const ctx = makeContext({ blenderAvailable: true });
    const decision = engine.decideStrategy(
      {
        name: "Electric Delivery Bike",
        assetType: "individual_3d_asset",
        prompt: "cargo bike",
        category: "vehicles",
        isCustomGeometry: true,
      },
      ctx,
    );
    expect(decision.strategy).toBe("strategy_c_blender");
    expect(decision.recommendedTool).toBe("blender_bridge");
  });

  it("routes materials to generate_material if usable, else searches decals", () => {
    const withTool = makeContext({ usableTools: ["generate_material"] });
    const decWithTool = engine.decideStrategy(
      {
        name: "Limestone",
        assetType: "surface_material",
        prompt: "limestone wall",
        category: "materials",
      },
      withTool,
    );
    expect(decWithTool.strategy).toBe("strategy_b_ai_generation");
    expect(decWithTool.recommendedTool).toBe("generate_material");

    const withoutTool = makeContext({ usableTools: ["search_asset"] });
    const decWithoutTool = engine.decideStrategy(
      {
        name: "Limestone",
        assetType: "surface_material",
        prompt: "limestone wall",
        category: "materials",
      },
      withoutTool,
    );
    expect(decWithoutTool.strategy).toBe("strategy_a_search");
    expect(decWithoutTool.recommendedTool).toBe("search_asset");
  });
});

describe("AssetSecurityInspector", () => {
  const inspector = new AssetSecurityInspector();

  it("detects malicious backdoor patterns like loadstring and remote requires", () => {
    const badCode = `
      local http = game:GetService("HttpService")
      local f = loadstring("print('evil')")
      require(123456789):Infect(game)
    `;
    const report = inspector.inspectScriptSource("InfectedScript", badCode);
    expect(report.safeToUse).toBe(false);
    expect(report.issues.some((i) => i.type === "dynamic_execution")).toBe(true);
    expect(report.issues.some((i) => i.type === "suspicious_require")).toBe(true);
  });

  it("approves clean and standard gameplay scripts", () => {
    const cleanCode = `
      local part = script.Parent
      part.Touched:Connect(function(hit)
        local hum = hit.Parent:FindFirstChildOfClass("Humanoid")
        if hum then hum:TakeDamage(10) end
      end)
    `;
    const report = inspector.inspectScriptSource("DoorTrap", cleanCode);
    expect(report.safeToUse).toBe(true);
    expect(report.issues).toHaveLength(0);
  });

  it("only generates sanitization scripts for literal instance paths", () => {
    const generated = inspector.generateSanitizationScript("game.Workspace.GeneratedModel");
    expect(generated).toContain('ipairs({"Workspace", "GeneratedModel"})');
    expect(() => inspector.generateSanitizationScript("Workspace.Model; require(123456)")).toThrow(
      "Model path must contain only dot-separated Luau instance names.",
    );
  });
});

describe("SmartAssetLibrary", () => {
  const entry = (id: string, sha256: string): LibraryAssetEntry => ({
    id,
    name: "Stone road material",
    category: "materials",
    description: "Test entry",
    tags: ["stone", "road"],
    source: "bloxbot_builtin",
    license: {
      type: "CC0",
      author: "Test fixture",
      sourceUrl: "https://example.invalid",
      commercialUseAllowed: true,
      attributionRequired: false,
    },
    fileFormat: "glb",
    fileSizeBytes: 1,
    sha256,
  });

  it("does not claim bundled assets without verified files and provenance", () => {
    const library = new SmartAssetLibrary(DEFAULT_LIBRARY_INDEX);
    expect(DEFAULT_LIBRARY_INDEX).toEqual([]);
    expect(library.getAllEntries()).toEqual([]);
  });

  it("computes actual SHA-256 digests", async () => {
    const library = new SmartAssetLibrary([]);
    const previousCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: webcrypto });
    try {
      await expect(library.computeHash("abc")).resolves.toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
    } finally {
      Object.defineProperty(globalThis, "crypto", { configurable: true, value: previousCrypto });
    }
  });

  it("rejects malformed checksums and prevents duplicates by SHA-256", () => {
    const library = new SmartAssetLibrary([]);
    const first = entry("first", "a".repeat(64));
    library.addEntry(first);

    const duplicateResult = library.addEntry({
      ...first,
      id: "duplicate_entry",
    });
    expect(duplicateResult.added).toBe(false);
    expect(duplicateResult.duplicateId).toBe(first.id);
    expect(() => library.addEntry(entry("invalid", "not-a-checksum"))).toThrow(
      "Asset SHA-256 must be 64 hexadecimal characters.",
    );
  });

  it("filters assets by category, keyword, and max triangles", () => {
    const library = new SmartAssetLibrary([entry("stone-road", "b".repeat(64))]);
    const results = library.search({
      keyword: "stone",
      category: "materials",
      commercialOnly: true,
    });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].tags).toContain("stone");
  });
});

describe("GenerationJobManager", () => {
  it("tracks jobs, prevents duplicate in-flight requests, and handles async polling", async () => {
    let callCount = 0;
    let releaseGeneration = () => {};
    const generationGate = new Promise<void>((resolve) => {
      releaseGeneration = resolve;
    });
    const mockCall = async (name: string) => {
      callCount += 1;
      if (name === "generate_mesh") {
        await generationGate;
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ job_id: "server-job-99" }) }],
        };
      }
      if (name === "wait_job_finished") {
        return {
          content: [
            { type: "text" as const, text: JSON.stringify({ finished: true, asset_id: "12345" }) },
          ],
        };
      }
      return { content: [{ type: "text" as const, text: "ok" }] };
    };

    const manager = new GenerationJobManager(mockCall, (name) =>
      name === "wait_job_finished"
        ? {
            name,
            description: "Wait for an asynchronous generation job.",
            inputSchema: {
              type: "object",
              properties: {
                studio_id: { type: "string" },
                job_id: { type: "string" },
              },
              required: ["studio_id", "job_id"],
            },
          }
        : undefined,
    );

    const job1 = await manager.startJob("studio-1", "generate_mesh", "cyberpunk crate");
    expect(job1.id).toBeDefined();
    expect(job1.status).toBe("running");

    const job2 = await manager.startJob("studio-1", "generate_mesh", "cyberpunk crate");
    expect(job2.id).toBe(job1.id);
    expect(callCount).toBe(1);

    releaseGeneration();
    for (
      let attempt = 0;
      attempt < 10 && manager.getJob(job1.id)?.status === "running";
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(manager.getJob(job1.id)?.status).toBe("completed");
  });

  it("fails safely when an asynchronous job has no discovered wait tool schema", async () => {
    const manager = new GenerationJobManager(
      async (name) => ({
        content: [
          {
            type: "text" as const,
            text: name === "generate_mesh" ? JSON.stringify({ job_id: "server-job-100" }) : "",
          },
        ],
      }),
      () => undefined,
    );

    const job = await manager.startJob("studio-1", "generate_mesh", "stone arch");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(manager.getJob(job.id)?.status).toBe("failed");
    expect(manager.getJob(job.id)?.error).toContain("wait_job_finished was not discovered");
  });
});

describe("RobloxPermissions and Safety", () => {
  it("blocks unauthorized destructive Open Cloud publishing without user consent", () => {
    const publishAttempt = checkToolPermission("open_cloud_invoke", { action: "publish" });
    expect(publishAttempt.allowed).toBe(false);
    expect(publishAttempt.requiresExplicitApproval).toBe(true);

    const readAttempt = checkToolPermission("open_cloud_invoke", { action: "get_universe" });
    expect(readAttempt.allowed).toBe(true);
  });

  it("redacts sensitive tokens and API keys from argument logs", () => {
    const logged = sanitizeArgumentsForLogging({
      studio_id: "studio-1",
      api_key: "roblox_secret_key_1234567890",
      auth_header: "Bearer secret-token-xyz",
    });
    expect(logged.api_key).toBe("[REDACTED]");
    expect(logged.studio_id).toBe("studio-1");
  });

  it("identifies permission denial errors", () => {
    expect(isPermissionError("Error: Open Cloud requires Full Access permission")).toBe(true);
    expect(isPermissionError("You are unauthorized to invoke this tool")).toBe(true);
    expect(isPermissionError("Syntax error in script line 12")).toBe(false);
  });
});

describe("RobloxStudioSessionManager and Discovery", () => {
  it("discovers targets and manages active studio instance", async () => {
    const mockCall = async () => ({
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            studios: [
              { studio_id: "s1", name: "Place One", place_id: "101" },
              { studio_id: "s2", name: "Place Two", place_id: "102" },
            ],
          }),
        },
      ],
    });

    const sessionManager = new RobloxStudioSessionManager(mockCall);
    const discovery = await sessionManager.refreshStudioTargets();
    expect(discovery.targets).toHaveLength(2);
    expect(discovery.targets[0].key).toBe("s1");
    expect(discovery.targets[1].key).toBe("s2");

    const resolved = await sessionManager.resolveStudioId("s2");
    expect(resolved).toBe("s2");

    await expect(sessionManager.resolveStudioId("non-existent")).rejects.toThrow("not connected");
  });

  it("validates tool arguments against actual schema requirements", () => {
    const tool = {
      name: "multi_edit",
      description: "edit script",
      requiredArgs: ["studio_id", "script_path"],
      optionalArgs: [],
      serverIdentity: "roblox-studio",
      status: "available" as const,
      schemaState: "ok" as const,
      category: "core" as const,
      lastError: null,
      discovered: true,
      contextRequirements: { requiresStudioId: true, supportedDatamodels: ["Edit" as const] },
    };

    const invalid = validateToolArguments(tool, { script_path: "Workspace.Script" });
    expect(invalid.valid).toBe(false);
    expect(invalid.missingRequired).toContain("studio_id");

    const valid = validateToolArguments(tool, {
      studio_id: "s1",
      script_path: "Workspace.Script",
      datamodel_type: "Edit",
    });
    expect(valid.valid).toBe(true);

    const badDatamodel = validateToolArguments(tool, {
      studio_id: "s1",
      script_path: "Workspace.Script",
      datamodel_type: "Client",
    });
    expect(badDatamodel.valid).toBe(false);
    expect(badDatamodel.errors.some((e) => e.includes("Invalid datamodel_type"))).toBe(true);
  });
});
