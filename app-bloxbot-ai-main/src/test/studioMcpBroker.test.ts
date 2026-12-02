import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { Context, Duration, Effect, Fiber, Layer, Schedule, TestClock, TestContext } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blenderMcpLaunchSpec,
  LIVE_BLENDER_TOOL_PREFIX,
  type LiveBlenderMcp,
  type LiveBlenderStatus,
  liveBlenderToolSchemaError,
} from "../../electron/services/BlenderMcpBridge";
import type { StudioMcpUpstream } from "../../electron/services/StudioMcpBroker";
import {
  describeConnectFailure,
  makeStudioMcpBrokerLayer,
  runStudioMcpStartup,
  StudioMcpBroker,
  StudioMcpBrokerError,
  StudioMcpConnectError,
  StudioMcpConnection,
  StudioMcpNotInstalledError,
  startStudioMcpBroker,
  studioMcpStartSchedule,
} from "../../electron/services/StudioMcpBroker";
import { nodeStudioMcpHelperProbe } from "../../electron/studioMcpHelper";
import {
  ADVANCED_3D_MODELING_TOOL_NAME,
  ASSET_SCRIPT_INSPECTION_TOOL_NAME,
  MODEL_GEOMETRY_VALIDATION_TOOL_NAME,
} from "../../electron/visual-engine/Advanced3DModelingTool";
import { LUAU_DIAGNOSTICS_TOOL_NAME } from "../../electron/visual-engine/LuauDiagnostics";
import { LUAU_IMPACT_ANALYSIS_TOOL_NAME } from "../../electron/visual-engine/LuauImpactAnalyzer";
import {
  PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
  RECORD_BUILD_PLAN_TOOL_NAME,
  RUN_BUILD_CHECK_TOOL_NAME,
  runBuildCheckTool,
  UPDATE_BUILD_TASK_TOOL_NAME,
} from "../../electron/visual-engine/ProductionWorkflowTools";
import { VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME } from "../../electron/visual-engine/VisualGameProductionWorkflow";
import { VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME } from "../../electron/visual-engine/VisualPerformanceAnalyzer";
import { VISUAL_PRODUCTION_PLANNING_TOOL_NAME } from "../../electron/visual-engine/VisualProductionPlanner";
import { VISUAL_SCENE_PLANNING_TOOL_NAME } from "../../electron/visual-engine/VisualScenePlanningTool";
import { describeError } from "../lib/errorReporting";

const tools: Tool[] = [
  {
    name: "script_read",
    description: "Read a live script",
    inputSchema: {
      type: "object",
      properties: { studio_id: { type: "string" }, script_path: { type: "string" } },
    },
  },
  {
    name: "list_roblox_studios",
    description: "List connected Roblox Studio instances",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "inspect_place",
    description: "Read the place",
    inputSchema: { type: "object", properties: { depth: { type: "number" } } },
  },
];

const rollbackTools: Tool[] = [
  "script_read",
  "multi_edit",
  "execute_luau",
  "list_roblox_studios",
].map((name) => ({
  name,
  description: `${name} for rollback tests`,
  inputSchema: {
    type: "object",
    properties: {
      studio_id: { type: "string" },
      script_path: { type: "string" },
      code: { type: "string" },
      datamodel_type: { type: "string" },
    },
  },
}));

function fakeUpstream(overrides: Partial<StudioMcpUpstream> = {}): StudioMcpUpstream {
  return {
    listTools: vi.fn().mockResolvedValue({ tools }),
    callTool: vi.fn().mockImplementation(async (name: string, args?: Record<string, unknown>) =>
      name === "list_roblox_studios"
        ? {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  studios: [
                    { studio_id: "studio-a" },
                    { studio_id: "studio-one" },
                    { studio_id: "studio-two" },
                  ],
                }),
              },
            ],
          }
        : name === "script_read"
          ? {
              content: [
                {
                  type: "text",
                  text:
                    args?.script_path === "ReplicatedStorage.Config"
                      ? "return {}"
                      : "local Config = require(script.Parent.Parent.ReplicatedStorage.Config)",
                },
              ],
            }
          : { content: [{ type: "text", text: "ok" }] },
    ),
    onToolsChanged: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function connect(info: { url: string }) {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(info.url));
  await client.connect(transport);
  cleanups.push(() => client.close());
  return client;
}

describe("Studio MCP broker", () => {
  it("binds the OpenCode adapter to loopback", async () => {
    const broker = await startStudioMcpBroker(fakeUpstream());
    cleanups.push(() => broker.close());

    expect(broker.info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  });

  it("forwards tool discovery and calls over standard MCP transport", async () => {
    const upstream = fakeUpstream();
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    await expect(client.listTools()).resolves.toEqual({
      tools: [
        ...tools,
        expect.objectContaining({ name: VISUAL_SCENE_PLANNING_TOOL_NAME }),
        expect.objectContaining({ name: VISUAL_PRODUCTION_PLANNING_TOOL_NAME }),
        expect.objectContaining({ name: VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME }),
        expect.objectContaining({ name: ADVANCED_3D_MODELING_TOOL_NAME }),
        expect.objectContaining({ name: MODEL_GEOMETRY_VALIDATION_TOOL_NAME }),
        expect.objectContaining({ name: ASSET_SCRIPT_INSPECTION_TOOL_NAME }),
        expect.objectContaining({ name: LUAU_IMPACT_ANALYSIS_TOOL_NAME }),
        expect.objectContaining({ name: LUAU_DIAGNOSTICS_TOOL_NAME }),
        expect.objectContaining({ name: RECORD_BUILD_PLAN_TOOL_NAME }),
        expect.objectContaining({ name: UPDATE_BUILD_TASK_TOOL_NAME }),
        runBuildCheckTool,
        expect.objectContaining({ name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME }),
        expect.objectContaining({ name: VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME }),
      ],
    });

    await expect(
      client.callTool({
        name: "inspect_place",
        arguments: { studio_id: "studio-a", depth: 3 },
      }),
    ).resolves.toMatchObject({ content: [{ type: "text", text: "ok" }] });
    expect(upstream.callTool).toHaveBeenCalledWith("inspect_place", {
      studio_id: "studio-a",
      depth: 3,
    });

    const workflowResult = await client.callTool({
      name: VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME,
      arguments: { prompt: "A small forest village" },
    });
    expect(workflowResult.isError).not.toBe(true);
    const workflowContent = workflowResult.content.find((part) => part.type === "text");
    expect(workflowContent?.type).toBe("text");
    if (workflowContent?.type !== "text") throw new Error("The workflow planner returned no plan.");
    expect(JSON.parse(workflowContent.text)).toMatchObject({
      planningOnly: true,
      executionStarted: false,
    });

    const modelResult = await client.callTool({
      name: ADVANCED_3D_MODELING_TOOL_NAME,
      arguments: { prompt: "A detailed oak tree" },
    });
    expect(modelResult.isError).not.toBe(true);
    const modelContent = modelResult.content.find((part) => part.type === "text");
    expect(modelContent?.type).toBe("text");
    if (modelContent?.type !== "text") throw new Error("The model planner returned no plan.");
    expect(JSON.parse(modelContent.text)).toMatchObject({
      planningOnly: true,
      executionStarted: false,
      validation: { status: "not_inspected", actualGeometryInspected: false },
    });
    const geometryValidation = await client.callTool({
      name: MODEL_GEOMETRY_VALIDATION_TOOL_NAME,
      arguments: {
        expected_dimensions: [4, 4, 4],
        observed_bounds: { min: [-2, 0, -2], max: [2, 4, 2] },
        expected_ground_y: 0,
      },
    });
    expect(geometryValidation.isError).not.toBe(true);
    expect(geometryValidation.content[0]).toMatchObject({ type: "text" });
    if (geometryValidation.content[0]?.type !== "text") {
      throw new Error("The geometry validator returned no report.");
    }
    expect(JSON.parse(geometryValidation.content[0].text)).toMatchObject({
      status: "incomplete",
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "dimensions", status: "passed" }),
      ]),
      visualInspection: "not_performed",
    });
    const scriptInspection = await client.callTool({
      name: ASSET_SCRIPT_INSPECTION_TOOL_NAME,
      arguments: { scripts: [{ name: "model/Script", source: "require(123456)" }] },
    });
    expect(scriptInspection.isError).not.toBe(true);
    const scriptReport = scriptInspection.content.find((part) => part.type === "text");
    expect(scriptReport?.type).toBe("text");
    if (scriptReport?.type !== "text") throw new Error("The script inspector returned no report.");
    expect(JSON.parse(scriptReport.text)).toMatchObject({
      heuristicOnly: true,
      status: "high_risk_indicators_found",
      certifiedSafe: false,
    });

    const impactResult = await client.callTool({
      name: LUAU_IMPACT_ANALYSIS_TOOL_NAME,
      arguments: {
        studio_id: "studio-a",
        scripts: [{ path: "ReplicatedStorage.Config" }, { path: "ServerScriptService.Main" }],
        focus_paths: ["ReplicatedStorage.Config"],
      },
    });
    expect(impactResult.isError).not.toBe(true);
    const impactReport = impactResult.content.find((part) => part.type === "text");
    expect(impactReport?.type).toBe("text");
    if (impactReport?.type !== "text") throw new Error("The Luau impact tool returned no report.");
    expect(JSON.parse(impactReport.text)).toMatchObject({
      analysisType: "bounded_static_candidate_analysis",
      focus: [
        {
          path: "ReplicatedStorage.Config",
          candidateConsumers: [expect.objectContaining({ path: "ServerScriptService.Main" })],
        },
      ],
    });
    expect(upstream.callTool).toHaveBeenCalledWith("script_read", {
      studio_id: "studio-a",
      script_path: "ReplicatedStorage.Config",
    });
    const untrustedImpactSource = await client.callTool({
      name: LUAU_IMPACT_ANALYSIS_TOOL_NAME,
      arguments: {
        studio_id: "studio-a",
        scripts: [{ path: "ReplicatedStorage.Config", source: "return 'untrusted'" }],
      },
    });
    expect(untrustedImpactSource.isError).toBe(true);
    expect(upstream.callTool).not.toHaveBeenCalledWith("script_read", {
      studio_id: "studio-a",
      script_path: "ReplicatedStorage.Config",
      source: "return 'untrusted'",
    });

    const performanceResult = await client.callTool({
      name: VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME,
      arguments: { studio_id: "studio-a" },
    });
    expect(performanceResult.isError).toBe(true);

    const planResult = await client.callTool({
      name: VISUAL_PRODUCTION_PLANNING_TOOL_NAME,
      arguments: {
        prompt: "A European city game with NPCs, rain, indoor shops, and mobile controls.",
      },
    });
    const planContent = planResult.content.find((part) => part.type === "text");
    expect(planContent?.type).toBe("text");
    if (planContent?.type !== "text") throw new Error("The planning tool returned no plan.");
    const planned = JSON.parse(planContent.text) as {
      planningOnly: boolean;
      plan: {
        style: { id: string };
        capabilities: { assetSearch: boolean };
        animation: { actions: Array<{ assetId: null }> } | null;
        vfx: unknown;
        audio: unknown;
        ui: unknown;
      };
    };
    expect(planned.planningOnly).toBe(true);
    expect(planned.plan.style.id).toBe("european");
    expect(planned.plan.capabilities.assetSearch).toBe(false);
    expect(planned.plan.animation?.actions.every((action) => action.assetId === null)).toBe(true);
    expect(planned.plan.vfx).not.toBeNull();
    expect(planned.plan.audio).not.toBeNull();
    expect(planned.plan.ui).not.toBeNull();
  });

  it("allows explicit Explorer UI edits through the broker while blocking raw Edit-mode tool calls", async () => {
    const executeTool: Tool = {
      name: "execute_luau",
      description: "Execute Luau",
      inputSchema: {
        type: "object",
        properties: {
          studio_id: { type: "string" },
          datamodel_type: { type: "string" },
          code: { type: "string" },
        },
        required: ["studio_id", "datamodel_type", "code"],
      },
    };
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: [...tools, executeTool] }),
      callTool: vi.fn(async (name: string) =>
        name === "list_roblox_studios"
          ? {
              content: [
                { type: "text", text: JSON.stringify({ studios: [{ studio_id: "studio-a" }] }) },
              ],
            }
          : name === "execute_luau"
            ? {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({ name: "Door", undoSnapshot: null }),
                  },
                ],
              }
            : { content: [{ type: "text", text: "ok" }] },
      ),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());

    await expect(
      Effect.runPromise(
        broker.editExplorerObject("studio-a", {
          action: "rename",
          name: "Door",
          path: "game.Workspace.Part",
          className: "Part",
        }),
      ),
    ).resolves.toMatchObject({ name: "Door" });
    const userEditCall = vi
      .mocked(upstream.callTool)
      .mock.calls.find(([name]) => name === "execute_luau");
    expect(userEditCall?.[1]).toMatchObject({ datamodel_type: "Edit" });

    const blocked = await Effect.runPromise(
      broker.callTool("execute_luau", {
        studio_id: "studio-a",
        datamodel_type: "Edit",
        code: 'workspace.Part.Name = "Door"',
      }),
    );
    expect(blocked.isError).toBe(true);
    expect(
      vi.mocked(upstream.callTool).mock.calls.filter(([name]) => name === "execute_luau"),
    ).toHaveLength(1);
  });

  it("offers a bounded local Blender workflow without a Studio connection", async () => {
    const queuedTask = {
      id: "a".repeat(32),
      kind: "blender.asset",
      name: "European house",
      status: "queued" as const,
      progress: 0,
      message: "Queued",
      route: null,
      agent_id: null,
      depends_on: [],
      result: null,
      error: null,
      request: null,
      resumable: false,
      checkpoint: null,
      checkpoints: [],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    const localTasks = {
      submit: vi.fn().mockResolvedValue(queuedTask),
      get: vi.fn().mockResolvedValue(queuedTask),
    };
    const upstream = fakeUpstream({
      ready: vi.fn().mockRejectedValue(new Error("Studio is not connected")),
      listTools: vi.fn().mockRejectedValue(new Error("Studio is not connected")),
    });
    const broker = await startStudioMcpBroker(upstream, localTasks);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      VISUAL_SCENE_PLANNING_TOOL_NAME,
      VISUAL_PRODUCTION_PLANNING_TOOL_NAME,
      VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME,
      ADVANCED_3D_MODELING_TOOL_NAME,
      MODEL_GEOMETRY_VALIDATION_TOOL_NAME,
      ASSET_SCRIPT_INSPECTION_TOOL_NAME,
      LUAU_IMPACT_ANALYSIS_TOOL_NAME,
      LUAU_DIAGNOSTICS_TOOL_NAME,
      RECORD_BUILD_PLAN_TOOL_NAME,
      UPDATE_BUILD_TASK_TOOL_NAME,
      RUN_BUILD_CHECK_TOOL_NAME,
      PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
      VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME,
      "bloxbot_generate_blender_asset",
      "bloxbot_get_blender_asset_task",
    ]);

    const result = await client.callTool({
      name: "bloxbot_generate_blender_asset",
      arguments: { name: "European house", profile: "european_house", width: 18 },
    });
    expect(result).toMatchObject({ content: [{ type: "text" }] });
    expect(localTasks.submit).toHaveBeenCalledWith({
      name: "European house",
      profile: "european_house",
      width: 18,
    });
    const invalid = await client.callTool({
      name: "bloxbot_generate_blender_asset",
      arguments: { name: "Unsafe", profile: "european_house", python: "print('x')" },
    });
    expect(invalid.isError).toBe(true);
    expect(localTasks.submit).toHaveBeenCalledOnce();

    await client.callTool({
      name: "bloxbot_get_blender_asset_task",
      arguments: { task_id: queuedTask.id },
    });
    expect(localTasks.get).toHaveBeenCalledWith(queuedTask.id);
  });

  it("connects the live Blender MCP on demand and forwards only discovered schemas", async () => {
    let connected = false;
    let notifyToolsChanged: (() => void) | null = null;
    const blenderTools: Tool[] = [
      {
        name: "get_scene_info",
        description: "Inspect the live Blender scene",
        inputSchema: { type: "object", properties: { query: { type: "string" } } },
      },
    ];
    const status = (): LiveBlenderStatus => ({
      state: connected ? "connected" : "disconnected",
      blenderVersion: connected ? "4.5.0" : null,
      toolCount: connected ? blenderTools.length : 0,
      toolNames: connected
        ? blenderTools.map((tool) => `${LIVE_BLENDER_TOOL_PREFIX}${tool.name}`)
        : [],
      message: connected ? "Connected to Blender 4.5.0." : "Not connected.",
    });
    const liveBlenderMcp: LiveBlenderMcp = {
      status,
      connect: vi.fn(async () => {
        connected = true;
        notifyToolsChanged?.();
        return status();
      }),
      disconnect: vi.fn(async () => {
        connected = false;
        notifyToolsChanged?.();
        return status();
      }),
      listTools: vi.fn(async () =>
        connected
          ? blenderTools.map((tool) => ({
              ...tool,
              name: `${LIVE_BLENDER_TOOL_PREFIX}${tool.name}`,
              description: `${tool.description}\n\nBloxBot live Blender integration. This operates on the open Blender document; inspect it first, preserve unrelated objects, and verify changes with get_scene_info and look.`,
            }))
          : [],
      ),
      callTool: vi.fn(async (name, args) => ({
        content: [{ type: "text" as const, text: JSON.stringify({ name, args }) }],
      })),
      onToolsChanged: (listener) => {
        notifyToolsChanged = listener;
      },
      close: vi.fn().mockResolvedValue(undefined),
    };
    const broker = await startStudioMcpBroker(fakeUpstream(), undefined, liveBlenderMcp);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    const initialTools = await client.listTools();
    expect(initialTools.tools.map((tool) => tool.name)).toContain("bloxbot_connect_live_blender");
    expect(initialTools.tools.map((tool) => tool.name)).not.toContain(
      `${LIVE_BLENDER_TOOL_PREFIX}get_scene_info`,
    );

    await client.callTool({
      name: "bloxbot_connect_live_blender",
      arguments: {},
    });
    expect(liveBlenderMcp.connect).toHaveBeenCalledOnce();
    const liveTools = await client.listTools();
    const sceneTool = liveTools.tools.find(
      (tool) => tool.name === `${LIVE_BLENDER_TOOL_PREFIX}get_scene_info`,
    );
    expect(sceneTool?.inputSchema).toEqual(blenderTools[0].inputSchema);
    expect(sceneTool?.description).toContain("preserve unrelated objects");

    const result = await client.callTool({
      name: `${LIVE_BLENDER_TOOL_PREFIX}get_scene_info`,
      arguments: { query: "House" },
    });
    expect(result).toMatchObject({
      content: [
        { type: "text", text: expect.stringContaining('"name":"bloxbot_blender__get_scene_info"') },
      ],
    });
    expect(liveBlenderMcp.callTool).toHaveBeenCalledWith(
      `${LIVE_BLENDER_TOOL_PREFIX}get_scene_info`,
      { query: "House" },
    );

    await client.callTool({ name: "bloxbot_disconnect_live_blender", arguments: {} });
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(
      `${LIVE_BLENDER_TOOL_PREFIX}get_scene_info`,
    );
  });

  it("launches the optional Blender MCP in loopback, offline, safe, telemetry-disabled mode", () => {
    const launch = blenderMcpLaunchSpec("win32", { PATH: "C:\\tools" });
    expect(launch.command).toBe("uvx.exe");
    expect(launch.args).toEqual([
      "--offline",
      "mcp-for-blender",
      "--host",
      "127.0.0.1",
      "--port",
      "9876",
    ]);
    expect(launch.env).toMatchObject({
      BLENDER_HOST: "127.0.0.1",
      BLENDER_PORT: "9876",
      BLENDER_MCP_SAFE_MODE: "1",
      DISABLE_TELEMETRY: "1",
    });
    expect(launch.env).not.toHaveProperty("OPENAI_API_KEY");
  });

  it("validates live Blender tool arguments against the discovered input schema", () => {
    const tool: Tool = {
      name: "create_asset",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: { name: { type: "string", minLength: 2 } },
      },
    };

    expect(liveBlenderToolSchemaError(tool, { name: "House" })).toBeNull();
    expect(liveBlenderToolSchemaError(tool, {})).toContain("required");
    expect(liveBlenderToolSchemaError(tool, { name: "House", python: "unsafe" })).toContain(
      "not an advertised property",
    );
    expect(liveBlenderToolSchemaError({ ...tool, inputSchema: { type: "string" } })).toContain(
      "invalid input schema",
    );
  });

  it("plans against live Studio tools without executing or fabricating a Studio operation", async () => {
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({
        tools: [
          ...tools,
          {
            name: "generate_scene",
            description: "Generate a scene",
            inputSchema: { type: "object", properties: { studio_id: { type: "string" } } },
          },
        ],
      }),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    const result = await client.callTool({
      name: VISUAL_SCENE_PLANNING_TOOL_NAME,
      arguments: { prompt: "A compact European city street", dimensions: [96, 64, 128] },
    });
    const textContent = result.content.find((part) => part.type === "text");
    if (!textContent || textContent.type !== "text") throw new Error("Planner returned no text.");
    const report = JSON.parse(textContent.text);

    expect(report.planningOnly).toBe(true);
    expect(report.studioToolsDiscovered).toContain("generate_scene");
    expect(report.assetDecisions).toContainEqual(
      expect.objectContaining({
        strategy: "strategy_b_ai_generation",
        studioTool: "generate_scene",
        studioToolAvailable: true,
      }),
    );
    expect(report.limitations[0]).toContain("No asset search was performed");
    expect(upstream.callTool).not.toHaveBeenCalled();
  });

  it("ranks only real asset search results and does not claim safety or licensing", async () => {
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({
        tools: [
          {
            name: "search_asset",
            description: "Search the asset catalog",
            inputSchema: {
              type: "object",
              properties: {
                query: { type: "string" },
                free_only: { type: "boolean" },
              },
              required: ["query"],
            },
          },
        ],
      }),
      callTool: vi.fn().mockResolvedValue({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              results: [
                { assetId: 123, name: "Oak Tree", assetType: "Model", price: 0 },
                { assetId: 456, name: "Car", assetType: "Model", price: 20 },
              ],
            }),
          },
        ],
      }),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    const result = await client.callTool({
      name: "search_asset",
      arguments: { studio_id: "studio-a", query: "oak tree", free_only: true },
    });
    const ranking = result.content.find(
      (part) => part.type === "text" && part.text.startsWith("BloxBot relevance ranking"),
    );

    expect(ranking?.type).toBe("text");
    if (!ranking || ranking.type !== "text") throw new Error("Asset ranking was not returned.");
    expect(ranking.text).toContain('"id": "123"');
    expect(ranking.text).not.toContain('"id": "456"');
    expect(ranking.text).toContain("not a license or safety verification");
    expect(upstream.callTool).toHaveBeenCalledOnce();
  });

  it("keeps concurrent clients stateless by forwarding each explicit studio_id", async () => {
    const upstream = fakeUpstream();
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const [firstClient, secondClient] = await Promise.all([
      connect(broker.info),
      connect(broker.info),
    ]);

    await Promise.all([
      firstClient.callTool({
        name: "inspect_place",
        arguments: { studio_id: "studio-one", depth: 2 },
      }),
      secondClient.callTool({
        name: "inspect_place",
        arguments: { studio_id: "studio-two", depth: 4 },
      }),
    ]);

    expect(upstream.callTool).toHaveBeenCalledWith("inspect_place", {
      studio_id: "studio-one",
      depth: 2,
    });
    expect(upstream.callTool).toHaveBeenCalledWith("inspect_place", {
      studio_id: "studio-two",
      depth: 4,
    });
  });

  it("exposes the upstream tool list and records tool activity", async () => {
    const upstream = fakeUpstream();
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());

    await expect(Effect.runPromise(broker.listTools)).resolves.toEqual({ tools });

    const client = await connect(broker.info);
    await client.callTool({
      name: "inspect_place",
      arguments: { studio_id: "studio-a", depth: 2 },
    });

    const activity = await Effect.runPromise(broker.toolActivity);
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({
      name: "inspect_place",
      isError: false,
      finishedAt: expect.any(Number),
    });
  });

  it("records failed tool calls with the server's error text", async () => {
    const upstream = fakeUpstream({
      callTool: vi.fn().mockResolvedValue({
        isError: true,
        content: [{ type: "text", text: "Studio rejected the edit" }],
      }),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());

    const client = await connect(broker.info);
    await client.callTool({ name: "inspect_place", arguments: { studio_id: "studio-a" } });

    const activity = await Effect.runPromise(broker.toolActivity);
    expect(activity[0]).toMatchObject({
      name: "inspect_place",
      isError: true,
      error: "Studio rejected the edit",
    });
  });

  it("creates the workspace directory before spawning the upstream (#76)", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "bloxbot-test-"));
    const workspace = join(tmp, "nested", "BloxBot");
    try {
      const layer = makeStudioMcpBrokerLayer({ workspace, platform: "linux" });
      await Effect.runPromise(Effect.scoped(Layer.build(layer)));
      expect(existsSync(workspace)).toBe(true);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

const closed = () =>
  new StudioMcpConnectError({
    message:
      "MCP error -32000: Connection closed (exit code 1, stderr: The system cannot find the path specified.)",
    cause: new Error("MCP error -32000: Connection closed"),
  });

// Same retry count as the real schedule, without the waits.
const instantSchedule = Schedule.recurs(4);

describe("Studio MCP startup (#106)", () => {
  it("retries five times over 30 seconds, then reports once", async () => {
    const connectUpstream = vi.fn<() => Promise<StudioMcpUpstream>>().mockRejectedValue(closed());
    const connection = new StudioMcpConnection(connectUpstream);
    const onFailure = vi.fn();
    // Lets the rejected attempt settle before the test clock moves on.
    const settle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 0)));

    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.fork(
          runStudioMcpStartup(connection, { schedule: studioMcpStartSchedule, onFailure }),
        );
        yield* settle;
        expect(connectUpstream).toHaveBeenCalledTimes(1);
        for (const [delay, attempts] of [
          [2, 2],
          [4, 3],
          [8, 4],
        ] as const) {
          yield* TestClock.adjust(Duration.seconds(delay));
          yield* settle;
          expect(connectUpstream).toHaveBeenCalledTimes(attempts);
        }
        expect(connection.status()).toEqual({ state: "starting" });
        expect(onFailure).not.toHaveBeenCalled();
        yield* TestClock.adjust(Duration.seconds(16));
        yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestContext.TestContext)),
    );

    expect(connectUpstream).toHaveBeenCalledTimes(5);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(connection.status()).toEqual({ state: "unavailable" });
  });

  it("recovers from a helper that closes during startup", async () => {
    const upstream = fakeUpstream();
    const connectUpstream = vi
      .fn<() => Promise<StudioMcpUpstream>>()
      .mockRejectedValueOnce(closed())
      .mockRejectedValueOnce(closed())
      .mockResolvedValue(upstream);
    const connection = new StudioMcpConnection(connectUpstream);
    const onFailure = vi.fn();

    expect(connection.status()).toEqual({ state: "starting" });
    await Effect.runPromise(
      runStudioMcpStartup(connection, { schedule: instantSchedule, onFailure }),
    );

    expect(connectUpstream).toHaveBeenCalledTimes(3);
    expect(connection.status()).toEqual({ state: "connected" });
    expect(onFailure).not.toHaveBeenCalled();
    await expect(connection.listTools()).resolves.toEqual({ tools });
  });

  it("reports once with the helper's output when every attempt closes", async () => {
    const connectUpstream = vi.fn<() => Promise<StudioMcpUpstream>>().mockRejectedValue(closed());
    const connection = new StudioMcpConnection(connectUpstream);
    const onFailure = vi.fn();

    await Effect.runPromise(
      runStudioMcpStartup(connection, { schedule: instantSchedule, onFailure }),
    );

    expect(connectUpstream).toHaveBeenCalledTimes(5);
    expect(connection.status()).toEqual({ state: "unavailable" });
    expect(onFailure).toHaveBeenCalledOnce();
    const reported = onFailure.mock.calls[0]?.[0];
    expect(reported).toBeInstanceOf(StudioMcpBrokerError);
    expect(describeError(reported).message).toBe(
      "Failed to connect to Studio MCP at startup (cause: MCP error -32000: Connection closed (exit code 1, stderr: The system cannot find the path specified.))",
    );
  });

  it("doesn't retry or report when Studio isn't installed", async () => {
    const connectUpstream = vi
      .fn<() => Promise<StudioMcpUpstream>>()
      .mockRejectedValue(
        new StudioMcpNotInstalledError({ message: "Studio MCP helper not found" }),
      );
    const connection = new StudioMcpConnection(connectUpstream);
    const onFailure = vi.fn();

    await Effect.runPromise(
      runStudioMcpStartup(connection, { schedule: instantSchedule, onFailure }),
    );

    expect(connectUpstream).toHaveBeenCalledOnce();
    expect(connection.status()).toEqual({ state: "not_installed" });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("keeps the app usable and reports Studio isn't installed when the helper is missing", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "bloxbot-test-"));
    const onStartFailure = vi.fn();
    try {
      const status = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(
              makeStudioMcpBrokerLayer({
                workspace: join(tmp, "BloxBot"),
                // No Roblox\mcp.bat under this LOCALAPPDATA, as on a PC without Studio.
                platform: "win32",
                localAppData: tmp,
                // No Studio registry entry either, even when the tests run on a PC with Studio.
                helperProbe: { ...nodeStudioMcpHelperProbe, queryContentFolder: async () => null },
                onStartFailure,
                startSchedule: instantSchedule,
              }),
            );
            const broker = Context.get(context, StudioMcpBroker);
            expect(broker.info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
            yield* Effect.promise(() =>
              vi.waitFor(async () => {
                const current = await Effect.runPromise(broker.status);
                if (current.state === "starting") throw new Error("still starting");
              }),
            );
            return yield* broker.status;
          }),
        ),
      );
      expect(status).toEqual({ state: "not_installed" });
      expect(onStartFailure).not.toHaveBeenCalled();
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("refuses new sessions until Studio connects, then reconnects on demand", async () => {
    let now = 0;
    const upstream = fakeUpstream();
    const connectUpstream = vi
      .fn<() => Promise<StudioMcpUpstream>>()
      .mockRejectedValueOnce(closed())
      .mockResolvedValue(upstream);
    const connection = new StudioMcpConnection(connectUpstream, {
      reconnectIntervalMs: 5_000,
      now: () => now,
    });
    await Effect.runPromise(runStudioMcpStartup(connection, { schedule: Schedule.stop }));
    expect(connection.status()).toEqual({ state: "unavailable" });

    const broker = await startStudioMcpBroker(connection);
    cleanups.push(() => broker.close());

    // Too soon after the last attempt: no new helper is spawned.
    await expect(connect(broker.info)).rejects.toThrow(/503|not available/);
    expect(connectUpstream).toHaveBeenCalledOnce();

    now = 5_000;
    const client = await connect(broker.info);
    expect(connectUpstream).toHaveBeenCalledTimes(2);
    expect(connection.status()).toEqual({ state: "connected" });
    await expect(client.listTools()).resolves.toEqual({
      tools: [
        ...tools,
        expect.objectContaining({ name: VISUAL_SCENE_PLANNING_TOOL_NAME }),
        expect.objectContaining({ name: VISUAL_PRODUCTION_PLANNING_TOOL_NAME }),
        expect.objectContaining({ name: VISUAL_GAME_PRODUCTION_WORKFLOW_TOOL_NAME }),
        expect.objectContaining({ name: ADVANCED_3D_MODELING_TOOL_NAME }),
        expect.objectContaining({ name: MODEL_GEOMETRY_VALIDATION_TOOL_NAME }),
        expect.objectContaining({ name: ASSET_SCRIPT_INSPECTION_TOOL_NAME }),
        expect.objectContaining({ name: LUAU_IMPACT_ANALYSIS_TOOL_NAME }),
        expect.objectContaining({ name: LUAU_DIAGNOSTICS_TOOL_NAME }),
        expect.objectContaining({ name: RECORD_BUILD_PLAN_TOOL_NAME }),
        expect.objectContaining({ name: UPDATE_BUILD_TASK_TOOL_NAME }),
        runBuildCheckTool,
        expect.objectContaining({ name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME }),
        expect.objectContaining({ name: VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME }),
      ],
    });
    await expect(Effect.runPromise(broker.status)).resolves.toEqual({ state: "connected" });
  });

  it("reconnects when the helper closes after connecting", async () => {
    let closeListener: (() => void) | undefined;
    const first = fakeUpstream({
      onClose: (listener) => {
        closeListener = listener;
      },
    });
    const second = fakeUpstream();
    const connectUpstream = vi
      .fn<() => Promise<StudioMcpUpstream>>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const connection = new StudioMcpConnection(connectUpstream, { reconnectIntervalMs: 0 });
    await Effect.runPromise(runStudioMcpStartup(connection));

    expect(connection.serverGeneration()).toBe(1);
    closeListener?.();
    expect(connection.status()).toEqual({ state: "unavailable" });
    expect(connection.serverGeneration()).toBe(2);
    await connection.callTool("inspect_place", {});

    expect(second.callTool).toHaveBeenCalledWith("inspect_place", {}, undefined);
    expect(connection.status()).toEqual({ state: "connected" });
    expect(connection.serverGeneration()).toBe(3);
  });

  it("captures an approved script preview and restores only while the post-edit source is current", async () => {
    let source = "print('before')";
    const calls: string[] = [];
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: rollbackTools }),
      callTool: vi.fn(async (name, args) => {
        if (name !== "list_roblox_studios") calls.push(name);
        if (name === "list_roblox_studios") {
          return {
            content: [
              { type: "text", text: JSON.stringify({ studios: [{ studio_id: "studio-1" }] }) },
            ],
          };
        }
        if (name === "script_read") return { content: [{ type: "text", text: source }] };
        if (name === "execute_luau") {
          const code = String(args.code);
          if (code.includes('return "Script source updated"')) {
            if (source !== "print('before')") {
              return {
                content: [{ type: "text", text: "Script changed after review" }],
                isError: true,
              };
            }
            source = "print('after')";
            return { content: [{ type: "text", text: "Script source updated" }] };
          }
          if (source !== "print('after')") {
            return {
              content: [{ type: "text", text: "Script changed since this timeline step" }],
              isError: true,
            };
          }
          source = "print('before')";
          return { content: [{ type: "text", text: "Rollback applied" }] };
        }
        return { content: [{ type: "text", text: "unexpected tool" }], isError: true };
      }),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);
    await client.callTool({
      name: RECORD_BUILD_PLAN_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        project_key: "place:1",
        tasks: [{ id: "edit", title: "Edit the script" }],
        required_checks: ["playtest"],
      },
    });
    await client.callTool({
      name: UPDATE_BUILD_TASK_TOOL_NAME,
      arguments: { studio_id: "studio-1", task_id: "edit", status: "in_progress" },
    });
    const pendingEdit = client.callTool({
      name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        script_path: "game.Workspace.Script",
        new_source: "print('after')",
      },
    });
    let review: Awaited<ReturnType<typeof broker.listPendingScriptReviews>>[number] | undefined;
    for (let attempt = 0; attempt < 30 && !review; attempt += 1) {
      review = (await Effect.runPromise(broker.listPendingScriptReviews("studio-1")))[0];
      if (!review) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!review) throw new Error("Script review was not queued.");
    await Effect.runPromise(broker.decideScriptChangeReview("studio-1", review.id, true));

    const result = await pendingEdit;
    const metadata = result._meta?.bloxbotTimeline;
    expect(metadata).toMatchObject({
      action: "modified",
      path: "game.Workspace.Script",
      rollbackAvailable: true,
    });
    const changeId =
      metadata !== null && typeof metadata === "object" && "id" in metadata ? metadata.id : null;
    expect(typeof changeId).toBe("string");
    if (typeof changeId !== "string") throw new Error("No rollback ID was returned");

    await Effect.runPromise(broker.rollbackScriptChange("studio-1", changeId));
    expect(source).toBe("print('before')");
    expect(calls).toEqual([
      "script_read",
      "script_read",
      "execute_luau",
      "script_read",
      "execute_luau",
      "script_read",
    ]);
    const executionCall = vi
      .mocked(upstream.callTool)
      .mock.calls.find(
        ([name, args]) =>
          name === "execute_luau" && String(args.code).includes("Rollback path is ambiguous"),
      );
    expect(executionCall?.[1]).toMatchObject({ datamodel_type: "Edit" });
    expect(String(executionCall?.[1].code)).toContain("Rollback path is ambiguous");
    expect(String(executionCall?.[1].code)).toContain("target.Source ~=");
  });

  it("refuses a rollback if Studio's script source changed after the edit", async () => {
    let source = "print('before')";
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: rollbackTools }),
      callTool: vi.fn(async (name, args) => {
        if (name === "list_roblox_studios") {
          return {
            content: [
              { type: "text", text: JSON.stringify({ studios: [{ studio_id: "studio-1" }] }) },
            ],
          };
        }
        if (name === "script_read") return { content: [{ type: "text", text: source }] };
        if (name === "execute_luau") {
          if (String(args.code).includes('return "Script source updated"')) {
            source = "print('after')";
            return { content: [{ type: "text", text: "Script source updated" }] };
          }
          return {
            content: [{ type: "text", text: "Script changed since this timeline step" }],
            isError: true,
          };
        }
        return { content: [{ type: "text", text: "unexpected tool" }], isError: true };
      }),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);
    await client.callTool({
      name: RECORD_BUILD_PLAN_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        project_key: "place:1",
        tasks: [{ id: "edit", title: "Edit the script" }],
        required_checks: ["rollback_check"],
      },
    });
    await client.callTool({
      name: UPDATE_BUILD_TASK_TOOL_NAME,
      arguments: { studio_id: "studio-1", task_id: "edit", status: "in_progress" },
    });
    const pendingEdit = client.callTool({
      name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        script_path: "game.Workspace.Script",
        new_source: "print('after')",
      },
    });
    let review: Awaited<ReturnType<typeof broker.listPendingScriptReviews>>[number] | undefined;
    for (let attempt = 0; attempt < 30 && !review; attempt += 1) {
      review = (await Effect.runPromise(broker.listPendingScriptReviews("studio-1")))[0];
      if (!review) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!review) throw new Error("Script review was not queued.");
    await Effect.runPromise(broker.decideScriptChangeReview("studio-1", review.id, true));
    const result = await pendingEdit;
    const metadata = result._meta?.bloxbotTimeline;
    const changeId =
      metadata !== null && typeof metadata === "object" && "id" in metadata ? metadata.id : null;
    if (typeof changeId !== "string") throw new Error("No rollback ID was returned");
    source = "print('changed elsewhere')";

    await expect(
      Effect.runPromise(broker.rollbackScriptChange("studio-1", changeId)),
    ).rejects.toThrow("Script changed since this timeline step");
    expect(source).toBe("print('changed elsewhere')");
  });

  it("persists build plans and gates script edits on an approved diff", async () => {
    let source = "print('before')";
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: rollbackTools }),
      callTool: vi.fn(async (name, args) => {
        if (name === "list_roblox_studios") {
          return {
            content: [
              { type: "text", text: JSON.stringify({ studios: [{ studio_id: "studio-1" }] }) },
            ],
          };
        }
        if (name === "script_read") return { content: [{ type: "text", text: source }] };
        if (name === "execute_luau") {
          expect(args.datamodel_type).toBe("Edit");
          expect(String(args.code)).toContain("if target.Source ~= ");
          source = "print('after')";
          return { content: [{ type: "text", text: "Script source updated" }] };
        }
        return { isError: true, content: [{ type: "text", text: "Unexpected tool call" }] };
      }),
    });

    const workspace = await mkdtemp(join(tmpdir(), "bloxbot-workflow-plan-"));
    cleanups.push(() => rm(workspace, { recursive: true, force: true }));
    const workflowFilePath = join(workspace, "plans.json");
    const broker = await startStudioMcpBroker(upstream, undefined, undefined, workflowFilePath);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    const blocked = await client.callTool({
      name: "multi_edit",
      arguments: { studio_id: "studio-1", script_path: "game.Workspace.Script" },
    });
    expect(blocked.isError).toBe(true);
    expect(upstream.callTool).not.toHaveBeenCalledWith("multi_edit", expect.anything());

    const plan = await client.callTool({
      name: "bloxbot_record_build_plan",
      arguments: {
        studio_id: "studio-1",
        project_key: "place:123",
        tasks: [{ id: "inspect", title: "Inspect the live script" }],
        required_checks: ["playtest"],
      },
    });
    expect(plan.isError).not.toBe(true);
    const persistedPlans = JSON.parse(await readFile(workflowFilePath, "utf8")) as Array<{
      studioId: string;
      projectKey: string;
    }>;
    expect(persistedPlans).toEqual([
      expect.objectContaining({ studioId: "studio-1", projectKey: "place:123" }),
    ]);
    const updatedTask = await client.callTool({
      name: UPDATE_BUILD_TASK_TOOL_NAME,
      arguments: { studio_id: "studio-1", task_id: "inspect", status: "in_progress" },
    });
    expect(updatedTask.isError).not.toBe(true);
    const updatedPlans = JSON.parse(await readFile(workflowFilePath, "utf8")) as Array<{
      tasks: Array<{ id: string; status: string }>;
    }>;
    expect(updatedPlans[0]?.tasks[0]).toEqual({
      id: "inspect",
      title: "Inspect the live script",
      status: "in_progress",
    });

    const pendingEdit = client.callTool({
      name: "bloxbot_preview_script_change",
      arguments: {
        studio_id: "studio-1",
        script_path: "game.Workspace.Script",
        new_source: "print('after')",
        summary: "Update the script",
      },
    });
    let review: Awaited<ReturnType<typeof broker.listPendingScriptReviews>>[number] | undefined;
    for (let attempt = 0; attempt < 30 && !review; attempt += 1) {
      review = (await Effect.runPromise(broker.listPendingScriptReviews("studio-1")))[0];
      if (!review) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(review).toMatchObject({
      path: "game.Workspace.Script",
      summary: "Update the script",
      diff: expect.stringContaining("-print('before')"),
    });
    if (!review) throw new Error("Script review was not queued.");
    await Effect.runPromise(broker.decideScriptChangeReview("studio-1", review.id, true));

    const result = await pendingEdit;
    expect(result.isError).not.toBe(true);
    expect(source).toBe("print('after')");
    expect(result.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("applied_and_verified"),
      }),
    );
    expect(result._meta?.bloxbotReview).toMatchObject({
      type: "script_change",
      studioId: "studio-1",
      path: "game.Workspace.Script",
      decision: "approved",
    });
  });

  it("creates a new script only after preview approval and rechecks the destination", async () => {
    let source: string | null = null;
    const newSource = "return 42";
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: rollbackTools }),
      callTool: vi.fn(async (name, args) => {
        if (name === "list_roblox_studios") {
          return {
            content: [
              { type: "text", text: JSON.stringify({ studios: [{ studio_id: "studio-1" }] }) },
            ],
          };
        }
        if (name === "script_read") {
          return source === null
            ? { isError: true, content: [{ type: "text", text: "Script not found" }] }
            : { content: [{ type: "text", text: source }] };
        }
        if (name === "execute_luau") {
          const code = String(args.code);
          if (code.includes('return found and "target_exists" or "target_missing"')) {
            return {
              content: [
                { type: "text", text: source === null ? "target_missing" : "target_exists" },
              ],
            };
          }
          expect(code).toContain('Instance.new("ModuleScript")');
          expect(code).toContain("target.Name = targetName");
          source = newSource;
          return { content: [{ type: "text", text: "Script created" }] };
        }
        return { isError: true, content: [{ type: "text", text: "Unexpected tool call" }] };
      }),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    await client.callTool({
      name: RECORD_BUILD_PLAN_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        project_key: "place:1",
        tasks: [{ id: "create", title: "Create a module script" }],
        required_checks: ["luau"],
      },
    });
    await client.callTool({
      name: UPDATE_BUILD_TASK_TOOL_NAME,
      arguments: { studio_id: "studio-1", task_id: "create", status: "in_progress" },
    });
    const pendingCreate = client.callTool({
      name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        script_path: "game.ReplicatedStorage.GameConfig",
        script_class: "ModuleScript",
        new_source: newSource,
        summary: "Add the shared game config module",
      },
    });
    let review: Awaited<ReturnType<typeof broker.listPendingScriptReviews>>[number] | undefined;
    for (let attempt = 0; attempt < 30 && !review; attempt += 1) {
      review = (await Effect.runPromise(broker.listPendingScriptReviews("studio-1")))[0];
      if (!review) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(review).toMatchObject({
      path: "game.ReplicatedStorage.GameConfig",
      action: "created",
      diff: "+return 42",
    });
    if (!review) throw new Error("Script creation review was not queued.");
    await Effect.runPromise(broker.decideScriptChangeReview("studio-1", review.id, true));

    const result = await pendingCreate;
    expect(result.isError).not.toBe(true);
    expect(source).toBe(newSource);
    expect(result.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("created_and_verified"),
      }),
    );
    expect(result._meta?.bloxbotTimeline).toMatchObject({
      action: "created",
      path: "game.ReplicatedStorage.GameConfig",
      rollbackAvailable: false,
    });

    const duplicate = await client.callTool({
      name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        script_path: "game.ReplicatedStorage.GameConfig",
        script_class: "ModuleScript",
        new_source: "return {}",
      },
    });
    expect(duplicate.isError).toBe(true);
    expect(duplicate.content).toContainEqual(
      expect.objectContaining({ type: "text", text: expect.stringContaining("already exists") }),
    );
  });

  it("invalidates previously passing checks before an approved script write", async () => {
    let source = "print('before')";
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: rollbackTools }),
      callTool: vi.fn(async (name) => {
        if (name === "list_roblox_studios") {
          return {
            content: [
              { type: "text", text: JSON.stringify({ studios: [{ studio_id: "studio-1" }] }) },
            ],
          };
        }
        if (name === "script_read") return { content: [{ type: "text", text: source }] };
        if (name === "execute_luau") {
          source = "print('after')";
          return { content: [{ type: "text", text: "Script source updated" }] };
        }
        return { isError: true, content: [{ type: "text", text: "Unexpected tool call" }] };
      }),
    });
    const workspace = await mkdtemp(join(tmpdir(), "bloxbot-stale-check-"));
    cleanups.push(() => rm(workspace, { recursive: true, force: true }));
    const workflowFilePath = join(workspace, "plans.json");
    await writeFile(
      workflowFilePath,
      JSON.stringify([
        {
          studioId: "studio-1",
          projectKey: "place:1",
          tasks: [
            { id: "inspect", title: "Inspect the script", status: "completed" },
            { id: "edit", title: "Apply the approved edit", status: "in_progress" },
          ],
          requiredChecks: ["lint"],
          checkResults: [
            {
              checkId: "lint",
              toolName: LUAU_DIAGNOSTICS_TOOL_NAME,
              status: "pass",
              evidence: "Clean result from before the edit.",
              recordedAt: 1,
            },
          ],
          updatedAt: 1,
        },
      ]),
    );
    const broker = await startStudioMcpBroker(upstream, undefined, undefined, workflowFilePath);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);
    const pendingEdit = client.callTool({
      name: PREVIEW_SCRIPT_CHANGE_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        script_path: "game.Workspace.Script",
        new_source: "print('after')",
      },
    });
    let review: Awaited<ReturnType<typeof broker.listPendingScriptReviews>>[number] | undefined;
    for (let attempt = 0; attempt < 30 && !review; attempt += 1) {
      review = (await Effect.runPromise(broker.listPendingScriptReviews("studio-1")))[0];
      if (!review) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!review) throw new Error("Script review was not queued.");
    await Effect.runPromise(broker.decideScriptChangeReview("studio-1", review.id, true));
    expect((await pendingEdit).isError).not.toBe(true);

    const plan = await Effect.runPromise(broker.getBuildPlan("studio-1"));
    expect(plan?.checkResults).toEqual([]);
    expect(plan?.tasks[1]).toMatchObject({ id: "edit", status: "in_progress" });
    expect(JSON.parse(await readFile(workflowFilePath, "utf8"))).toMatchObject([
      {
        checkResults: [],
        tasks: [
          { id: "inspect", status: "completed" },
          { id: "edit", status: "in_progress" },
        ],
      },
    ]);
  });

  it("records check outcomes from actual tool results and blocks the final task on unverified output", async () => {
    const consoleTool: Tool = {
      name: "get_console_output",
      description: "Read output",
      inputSchema: { type: "object", properties: { studio_id: { type: "string" } } },
    };
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: [...tools, consoleTool] }),
      callTool: vi.fn(async (name: string) =>
        name === "get_console_output"
          ? { content: [{ type: "text", text: JSON.stringify({ status: "pass" }) }] }
          : name === "list_roblox_studios"
            ? {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({ studios: [{ studio_id: "studio-1" }] }),
                  },
                ],
              }
            : { content: [{ type: "text", text: "ok" }] },
      ),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);

    await client.callTool({
      name: RECORD_BUILD_PLAN_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        project_key: "place:1",
        tasks: [{ id: "final", title: "Verify and report" }],
        required_checks: ["playtest", "Roblox Luau"],
      },
    });
    await client.callTool({
      name: UPDATE_BUILD_TASK_TOOL_NAME,
      arguments: { studio_id: "studio-1", task_id: "final", status: "in_progress" },
    });
    const result = await client.callTool({
      name: RUN_BUILD_CHECK_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        check_id: "playtest",
        tool_name: "get_console_output",
        tool_arguments: { studio_id: "studio-1" },
      },
    });
    const resultText = result.content?.find((part) => part.type === "text");
    expect(resultText?.type === "text" ? JSON.parse(resultText.text) : null).toMatchObject({
      status: "not_testable",
    });
    const luauCheck = await client.callTool({
      name: RUN_BUILD_CHECK_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        check_id: "Roblox Luau",
        tool_name: LUAU_DIAGNOSTICS_TOOL_NAME,
        tool_arguments: {
          scripts: [{ path: "game.ServerScriptService.Main", source: "return true" }],
          definitions: [{ package: "roblox", source: "declare namespace Roblox {}" }],
        },
      },
    });
    const luauCheckText = luauCheck.content?.find((part) => part.type === "text");
    expect(luauCheckText?.type === "text" ? JSON.parse(luauCheckText.text) : null).toMatchObject({
      status: "not_testable",
    });

    const plan = await Effect.runPromise(broker.getBuildPlan("studio-1"));
    expect(plan?.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: "playtest",
          toolName: "get_console_output",
          status: "not_testable",
        }),
        expect.objectContaining({
          checkId: "Roblox Luau",
          toolName: LUAU_DIAGNOSTICS_TOOL_NAME,
          status: "not_testable",
        }),
      ]),
    );
    const blockedCompletion = await client.callTool({
      name: UPDATE_BUILD_TASK_TOOL_NAME,
      arguments: { studio_id: "studio-1", task_id: "final", status: "completed" },
    });
    expect(blockedCompletion.isError).toBe(true);
    expect(upstream.callTool).toHaveBeenCalledWith("get_console_output", { studio_id: "studio-1" });
  });

  it("holds asset insertion until the exact Studio and asset ID receive a user decision", async () => {
    const insertTool: Tool = {
      name: "insert_asset",
      description: "Insert asset",
      inputSchema: {
        type: "object",
        properties: {
          studio_id: { type: "string" },
          asset_id: { type: "string", pattern: "^[1-9][0-9]*$" },
        },
        required: ["studio_id", "asset_id"],
        additionalProperties: false,
      },
    };
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: [...tools, insertTool] }),
      callTool: vi.fn().mockImplementation(async (name: string) =>
        name === "list_roblox_studios"
          ? {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ studios: [{ studio_id: "studio-a" }] }),
                },
              ],
            }
          : { content: [{ type: "text", text: "Inserted" }] },
      ),
    });
    const workspace = await mkdtemp(join(tmpdir(), "bloxbot-asset-checks-"));
    cleanups.push(() => rm(workspace, { recursive: true, force: true }));
    const workflowFilePath = join(workspace, "plans.json");
    await writeFile(
      workflowFilePath,
      JSON.stringify([
        {
          studioId: "studio-a",
          projectKey: "asset-review",
          tasks: [{ id: "insert", title: "Review and insert the asset", status: "in_progress" }],
          requiredChecks: ["asset-inspection"],
          checkResults: [
            {
              checkId: "asset-inspection",
              toolName: "bloxbot_check_luau",
              status: "pass",
              evidence: "Pass from before insertion",
              recordedAt: 1,
            },
          ],
          updatedAt: 1,
        },
      ]),
    );
    const broker = await startStudioMcpBroker(upstream, undefined, undefined, workflowFilePath);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);
    const input = { studio_id: "studio-a", asset_id: "123" };
    const insertion = client.callTool({ name: "insert_asset", arguments: input });

    await vi.waitFor(async () => {
      const activity = await Effect.runPromise(broker.toolActivity);
      expect(
        activity.some((call) => call.name === "insert_asset" && call.finishedAt === null),
      ).toBe(true);
    });
    expect(upstream.callTool).not.toHaveBeenCalledWith("insert_asset", input);
    await Effect.runPromise(broker.decideAssetInsertion("studio-a", "123", true));
    await expect(insertion).resolves.toMatchObject({
      content: expect.arrayContaining([{ type: "text", text: "Inserted" }]),
      _meta: {
        bloxbotReview: {
          type: "asset_insertion",
          studioId: "studio-a",
          assetId: "123",
          decision: "approved",
        },
      },
    });
    expect(upstream.callTool).toHaveBeenCalledWith("insert_asset", input);
    const plan = await Effect.runPromise(broker.getBuildPlan("studio-a"));
    expect(plan?.checkResults).toEqual([]);
  });

  it("does not execute asset insertion after review is declined or mismatched", async () => {
    const insertTool: Tool = {
      name: "insert_asset",
      description: "Insert asset",
      inputSchema: {
        type: "object",
        properties: {
          studio_id: { type: "string" },
          asset_id: { type: "string" },
        },
        required: ["studio_id", "asset_id"],
      },
    };
    const upstream = fakeUpstream({
      listTools: vi.fn().mockResolvedValue({ tools: [...tools, insertTool] }),
    });
    const broker = await startStudioMcpBroker(upstream);
    cleanups.push(() => broker.close());
    const client = await connect(broker.info);
    await client.callTool({
      name: RECORD_BUILD_PLAN_TOOL_NAME,
      arguments: {
        studio_id: "studio-1",
        project_key: "asset-review",
        tasks: [{ id: "insert", title: "Review and insert the asset" }],
        required_checks: ["asset-inspection"],
      },
    });
    await client.callTool({
      name: UPDATE_BUILD_TASK_TOOL_NAME,
      arguments: { studio_id: "studio-1", task_id: "insert", status: "in_progress" },
    });
    const input = { studio_id: "studio-1", asset_id: "987" };
    const insertion = client.callTool({ name: "insert_asset", arguments: input });

    await vi.waitFor(async () => {
      const activity = await Effect.runPromise(broker.toolActivity);
      expect(
        activity.some((call) => call.name === "insert_asset" && call.finishedAt === null),
      ).toBe(true);
    });
    await expect(
      Effect.runPromise(broker.decideAssetInsertion("studio-1", "123", true)),
    ).resolves.toBe(false);
    await Effect.runPromise(broker.decideAssetInsertion("studio-1", "987", false));
    await expect(insertion).resolves.toMatchObject({
      isError: true,
      content: expect.arrayContaining([
        { type: "text", text: expect.stringContaining("not approved") },
      ]),
    });
    expect(upstream.callTool).not.toHaveBeenCalledWith("insert_asset", input, expect.anything());
  });

  it("describes a closed helper with its exit status and stderr", () => {
    expect(
      describeConnectFailure(
        new Error("MCP error -32000: Connection closed"),
        { code: 1, signal: null },
        "\nThe system cannot find\n the path specified.\n",
      ),
    ).toBe(
      "MCP error -32000: Connection closed (exit code 1, stderr: The system cannot find the path specified.)",
    );
    expect(describeConnectFailure(new Error("boom"), undefined, "")).toBe("boom");
  });
});
