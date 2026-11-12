import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import { AssetDecisionEngine } from "./decision/AssetDecisionEngine";
import { RobloxCapabilityRegistry } from "./mcp/RobloxToolRegistry";
import { VisualScenePlanner } from "./planner/VisualScenePlanner";

export const VISUAL_SCENE_PLANNING_TOOL_NAME = "bloxbot_plan_visual_scene";

export const visualScenePlanningTool: Tool = {
  name: VISUAL_SCENE_PLANNING_TOOL_NAME,
  description:
    "Create a planning-only Roblox scene outline using the live Studio MCP tool list. This does not search for assets, change Studio, or execute generation.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        minLength: 1,
        maxLength: 4000,
        description: "The requested Roblox scene or environment.",
      },
      dimensions: {
        type: "array",
        minItems: 3,
        maxItems: 3,
        items: { type: "number", minimum: 16, maximum: 2048 },
        description: "Optional width, height, and length in studs.",
      },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
};

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function validDimensions(value: unknown): value is [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every(
      (dimension) =>
        typeof dimension === "number" &&
        Number.isFinite(dimension) &&
        dimension >= 16 &&
        dimension <= 2048,
    )
  );
}

export function planVisualScene(
  args: Record<string, unknown>,
  studioTools: readonly Tool[],
): CallToolResult {
  const prompt = args.prompt;
  const dimensions = args.dimensions;
  if (typeof prompt !== "string" || prompt.trim().length === 0 || prompt.length > 4000) {
    return errorResult("prompt must be a non-empty string of at most 4000 characters.");
  }
  if (
    Object.keys(args).some((key) => key !== "prompt" && key !== "dimensions") ||
    (dimensions !== undefined && !validDimensions(dimensions))
  ) {
    return errorResult(
      "Only prompt and optional dimensions [width, height, length] are accepted; dimensions must be three values from 16 to 2048 studs.",
    );
  }

  const planner = new VisualScenePlanner();
  const plan = planner.planScene(prompt.trim(), {
    ...(dimensions === undefined ? {} : { dimensions }),
  });
  const registry = new RobloxCapabilityRegistry();
  registry.registerAdvertisedTools(studioTools);
  const decisionEngine = new AssetDecisionEngine();
  const resolvedRequests = plan.assetRequests.map((request) => {
    const outcome = decisionEngine.decideStrategy(
      {
        name: request.name,
        assetType: request.assetType,
        prompt: request.prompt,
        category: request.category,
      },
      {
        registry,
        blenderAvailable: false,
        blenderVersion: null,
        assetManagerRunning: false,
      },
    );
    const executableTool =
      outcome.recommendedTool !== "unavailable" &&
      registry.isToolUsable(outcome.recommendedTool);
    return {
      ...request,
      strategy: outcome.strategy,
      strategyReason: outcome.reason,
      selectedToolOrSource: executableTool ? outcome.recommendedTool : undefined,
      decision: {
        recommendedTool: executableTool ? outcome.recommendedTool : null,
        toolAvailable: executableTool,
        searchQuery: outcome.searchQuery ?? null,
        requiresSafetyInspection: outcome.requiresSafetyInspection,
        validationRequirements: outcome.validationRequirements,
        candidates: outcome.candidates.map((candidate) => ({
          strategy: candidate.strategy,
          tool: candidate.tool,
          reachable: candidate.reachable,
          rationale: candidate.rationale,
        })),
      },
    };
  });

  const scene = { ...plan, assetRequests: resolvedRequests };
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            planningOnly: true,
            studioToolsDiscovered: studioTools.map((tool) => tool.name),
            scene,
            assetDecisions: resolvedRequests.map(({ name, assetType, strategy, strategyReason, decision }) => ({
              name,
              assetType,
              strategy,
              rationale: strategyReason,
              studioTool: decision.recommendedTool,
              studioToolAvailable: decision.toolAvailable,
              ...decision,
            })),
            limitations: [
              "No asset search was performed; search results and asset metadata must come from a live Studio tool call.",
              "No Studio content was changed. Review the plan and inspect the target place before executing changes.",
              "A null studioTool means no matching executable Studio MCP tool was discovered; the strategy is guidance, not a callable tool.",
            ],
          },
          null,
          2,
        ),
      },
    ],
  };
}
