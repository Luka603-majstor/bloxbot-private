import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";

import {
  analyzeVisualPerformance,
  VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME,
} from "../../electron/visual-engine/VisualPerformanceAnalyzer";

const executeLuau: Tool = {
  name: "execute_luau",
  description: "Execute Luau in Studio",
  inputSchema: {
    type: "object",
    properties: {
      studio_id: { type: "string" },
      datamodel_type: { type: "string", enum: ["Edit", "Server"] },
      code: { type: "string", minLength: 1 },
    },
    required: ["studio_id", "datamodel_type", "code"],
    additionalProperties: false,
  },
};

const metrics = {
  visitedInstances: 12,
  truncated: false,
  partCount: 6,
  meshPartCount: 2,
  unionCount: 0,
  anchoredPartCount: 6,
  unanchoredPartCount: 0,
  collidablePartCount: 4,
  scriptContainerCount: 1,
  particleEmitterCount: 2,
  enabledParticleEmitterCount: 1,
  aggregateEnabledParticleRate: 20,
  enabledBeamCount: 0,
  enabledTrailCount: 0,
  lightCount: 1,
  soundCount: 1,
  playingSoundCount: 0,
  surfaceAppearanceCount: 1,
  uniqueMaterialCount: 3,
  streamingEnabled: true,
};

function resultWithMetrics(): CallToolResult {
  return {
    content: [
      { type: "text", text: JSON.stringify({ scope: "Workspace.BloxBotStaging", metrics }) },
    ],
  };
}

describe("read-only visual performance analyzer", () => {
  it("validates the live schema, targets the selected Studio, and reports only returned measurements", async () => {
    const callTool = vi.fn().mockResolvedValue(resultWithMetrics());
    const result = await analyzeVisualPerformance(
      {
        studio_id: "studio-current",
        scope_path: "Workspace.BloxBotStaging",
        quality_profile: "BALANCED",
      },
      [executeLuau],
      callTool,
    );

    expect(callTool).toHaveBeenCalledOnce();
    expect(callTool).toHaveBeenCalledWith(
      "execute_luau",
      expect.objectContaining({
        studio_id: "studio-current",
        datamodel_type: "Edit",
        code: expect.stringContaining('"BloxBotStaging"'),
      }),
    );
    const content = result.content.find((part) => part.type === "text");
    if (!content || content.type !== "text") throw new Error("Missing performance report.");
    expect(JSON.parse(content.text)).toMatchObject({
      readOnly: true,
      qualityProfile: "BALANCED",
      metrics,
      limitations: expect.arrayContaining([
        expect.stringContaining("triangle counts"),
        expect.stringContaining("does not modify"),
      ]),
    });
  });

  it("does not call an absent tool, unsupported schema, or invalid workspace path", async () => {
    const callTool = vi.fn();
    const missing = await analyzeVisualPerformance({ studio_id: "studio-current" }, [], callTool);
    expect(missing.isError).toBe(true);
    expect(callTool).not.toHaveBeenCalled();

    const invalidPath = await analyzeVisualPerformance(
      { studio_id: "studio-current", scope_path: "Workspace.Bad-Name" },
      [executeLuau],
      callTool,
    );
    expect(invalidPath.isError).toBe(true);
    expect(callTool).not.toHaveBeenCalled();

    const unsupportedSchema = await analyzeVisualPerformance(
      { studio_id: "studio-current" },
      [
        {
          ...executeLuau,
          inputSchema: {
            type: "object",
            properties: { studio_id: { type: "string" }, code: { type: "string" } },
            required: ["studio_id", "code", "unmodeled"],
          },
        },
      ],
      callTool,
    );
    expect(unsupportedSchema.isError).toBe(true);
    expect(callTool).not.toHaveBeenCalled();
  });

  it("does not report success when Studio returns malformed probe output", async () => {
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
    const result = await analyzeVisualPerformance(
      { studio_id: "studio-current" },
      [executeLuau],
      callTool,
    );
    expect(result.isError).toBe(true);
  });

  it("compares actual measurements with a same-Studio, same-scope baseline", async () => {
    const baseline = {
      studioId: "studio-current",
      scope: "Workspace.BloxBotStaging",
      observedAt: "2026-01-01T00:00:00.000Z",
      metrics: { ...metrics, partCount: 4, enabledParticleEmitterCount: 0 },
    };
    const result = await analyzeVisualPerformance(
      { studio_id: "studio-current", scope_path: "Workspace.BloxBotStaging" },
      [executeLuau],
      vi.fn().mockResolvedValue(resultWithMetrics()),
      baseline,
    );
    const content = result.content.find((part) => part.type === "text");
    if (!content || content.type !== "text") throw new Error("Missing performance report.");
    expect(JSON.parse(content.text).comparison).toMatchObject({
      status: "compared",
      counts: {
        partCount: { before: 4, after: 6, delta: 2 },
      },
      measuredRegressions: [
        { metric: "partCount", before: 4, after: 6, delta: 2 },
        { metric: "enabledParticleEmitterCount", before: 0, after: 1, delta: 1 },
      ],
    });
  });

  it("does not compare snapshots from a different Studio or scope", async () => {
    const result = await analyzeVisualPerformance(
      { studio_id: "studio-current", scope_path: "Workspace.BloxBotStaging" },
      [executeLuau],
      vi.fn().mockResolvedValue(resultWithMetrics()),
      {
        studioId: "other-studio",
        scope: "Workspace.BloxBotStaging",
        observedAt: "2026-01-01T00:00:00.000Z",
        metrics,
      },
    );
    const content = result.content.find((part) => part.type === "text");
    if (!content || content.type !== "text") throw new Error("Missing performance report.");
    expect(JSON.parse(content.text).comparison.status).toBe("no_comparable_baseline");
  });

  it("uses the broker's own tool name", () => {
    expect(VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME).toBe("bloxbot_analyze_visual_performance");
  });
});
