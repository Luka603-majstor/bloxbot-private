import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

import {
  compileToolInputSchema,
  parseToolInputSchema,
} from "./mcp/RobloxToolSchemas";

export const VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME = "bloxbot_analyze_visual_performance";

export const VISUAL_QUALITY_PROFILES = ["LOW", "BALANCED", "HIGH", "ULTRA"] as const;
export type VisualQualityProfile = (typeof VISUAL_QUALITY_PROFILES)[number];

export const VISUAL_PERFORMANCE_TARGETS: Record<
  VisualQualityProfile,
  {
    partsPerSection: number;
    enabledParticleEmitters: number;
    particleRate: number;
    trianglesPerAsset: number;
    textureResolution: number;
  }
> = {
  LOW: {
    partsPerSection: 250,
    enabledParticleEmitters: 4,
    particleRate: 60,
    trianglesPerAsset: 4_000,
    textureResolution: 512,
  },
  BALANCED: {
    partsPerSection: 500,
    enabledParticleEmitters: 8,
    particleRate: 120,
    trianglesPerAsset: 8_000,
    textureResolution: 1_024,
  },
  HIGH: {
    partsPerSection: 1_000,
    enabledParticleEmitters: 16,
    particleRate: 250,
    trianglesPerAsset: 16_000,
    textureResolution: 2_048,
  },
  ULTRA: {
    partsPerSection: 2_000,
    enabledParticleEmitters: 32,
    particleRate: 500,
    trianglesPerAsset: 32_000,
    textureResolution: 4_096,
  },
};

export const visualPerformanceAnalysisTool: Tool = {
  name: VISUAL_PERFORMANCE_ANALYSIS_TOOL_NAME,
  description:
    "Run a bounded read-only Luau probe against a selected Studio instance and optional Workspace path. Compares measured counts with the previous successful snapshot for that exact Studio and scope during this BloxBot session. Reports instance, mesh, script, physics, material, effect, sound, and streaming counts; triangle/draw-call/texture data is unavailable unless another verified source provides it.",
  inputSchema: {
    type: "object",
    properties: {
      studio_id: {
        type: "string",
        minLength: 1,
        maxLength: 512,
        description: "Exact selected Studio key from list_roblox_studios.",
      },
      quality_profile: {
        type: "string",
        enum: [...VISUAL_QUALITY_PROFILES],
        description: "Heuristic targets for the generated section being reviewed.",
      },
      scope_path: {
        type: "string",
        minLength: 9,
        maxLength: 512,
        description: "Workspace or a dot-separated Workspace descendant path to measure.",
      },
    },
    required: ["studio_id"],
    additionalProperties: false,
  },
};

interface PerformanceMetrics {
  visitedInstances: number;
  truncated: boolean;
  partCount: number;
  meshPartCount: number;
  unionCount: number;
  anchoredPartCount: number;
  unanchoredPartCount: number;
  collidablePartCount: number;
  scriptContainerCount: number;
  particleEmitterCount: number;
  enabledParticleEmitterCount: number;
  aggregateEnabledParticleRate: number;
  enabledBeamCount: number;
  enabledTrailCount: number;
  lightCount: number;
  soundCount: number;
  playingSoundCount: number;
  surfaceAppearanceCount: number;
  uniqueMaterialCount: number;
  streamingEnabled: boolean;
}

export interface PerformanceSnapshot {
  studioId: string;
  scope: string;
  observedAt: string;
  metrics: PerformanceMetrics;
}

const MEASURED_REGRESSION_FIELDS = [
  "partCount",
  "unanchoredPartCount",
  "enabledParticleEmitterCount",
  "aggregateEnabledParticleRate",
  "enabledBeamCount",
  "enabledTrailCount",
  "lightCount",
  "playingSoundCount",
] as const;

const MAX_VISITED_INSTANCES = 200_000;
const PERFORMANCE_NUMBER_FIELDS = [
  "visitedInstances",
  "partCount",
  "meshPartCount",
  "unionCount",
  "anchoredPartCount",
  "unanchoredPartCount",
  "collidablePartCount",
  "scriptContainerCount",
  "particleEmitterCount",
  "enabledParticleEmitterCount",
  "aggregateEnabledParticleRate",
  "enabledBeamCount",
  "enabledTrailCount",
  "lightCount",
  "soundCount",
  "playingSoundCount",
  "surfaceAppearanceCount",
  "uniqueMaterialCount",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPerformanceMetrics(
  value: Record<string, unknown>,
): value is Record<string, unknown> & PerformanceMetrics {
  return (
    PERFORMANCE_NUMBER_FIELDS.every(
      (field) =>
        typeof value[field] === "number" &&
        Number.isFinite(value[field]) &&
        value[field] >= 0,
    ) &&
    typeof value.truncated === "boolean" &&
    typeof value.streamingEnabled === "boolean"
  );
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function validatePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= "Workspace".length &&
    value.length <= 512 &&
    value.split(".").every((segment, index) =>
      index === 0 && segment === "Workspace"
        ? true
        : /^[A-Za-z_][A-Za-z0-9_]*$/.test(segment),
    )
  );
}

function readOnlyProbeLuau(scopePath: string): string {
  const segments = scopePath.split(".").slice(1);
  const segmentTable = `{${segments.map((segment) => `"${segment}"`).join(", ")}}`;
  return [
    "local Workspace = game:GetService(\"Workspace\")",
    "local HttpService = game:GetService(\"HttpService\")",
    "local scope = Workspace",
    `for _, name in ipairs(${segmentTable}) do`,
    "    scope = scope:FindFirstChild(name)",
    "    if not scope then error(\"Requested Workspace scope was not found.\") end",
    "end",
    "local stack = {scope}",
    "local visited = 0",
    "local truncated = false",
    "local materials = {}",
    "local metrics = {",
    "    partCount = 0, meshPartCount = 0, unionCount = 0,",
    "    anchoredPartCount = 0, unanchoredPartCount = 0, collidablePartCount = 0,",
    "    scriptContainerCount = 0, particleEmitterCount = 0, enabledParticleEmitterCount = 0,",
    "    aggregateEnabledParticleRate = 0, enabledBeamCount = 0, enabledTrailCount = 0,",
    "    lightCount = 0, soundCount = 0, playingSoundCount = 0, surfaceAppearanceCount = 0,",
    "}",
    `while #stack > 0 and visited < ${MAX_VISITED_INSTANCES} do`,
    "    local instance = table.remove(stack)",
    "    visited += 1",
    "    for _, child in ipairs(instance:GetChildren()) do table.insert(stack, child) end",
    "    if instance:IsA(\"BasePart\") then",
    "        metrics.partCount += 1",
    "        materials[tostring(instance.Material)] = true",
    "        if instance.Anchored then metrics.anchoredPartCount += 1 else metrics.unanchoredPartCount += 1 end",
    "        if instance.CanCollide then metrics.collidablePartCount += 1 end",
    "    end",
    "    if instance:IsA(\"MeshPart\") then metrics.meshPartCount += 1 end",
    "    if instance:IsA(\"UnionOperation\") then metrics.unionCount += 1 end",
    "    if instance:IsA(\"Script\") or instance:IsA(\"LocalScript\") or instance:IsA(\"ModuleScript\") then",
    "        metrics.scriptContainerCount += 1",
    "    end",
    "    if instance:IsA(\"ParticleEmitter\") then",
    "        metrics.particleEmitterCount += 1",
    "        if instance.Enabled then",
    "            metrics.enabledParticleEmitterCount += 1",
    "            metrics.aggregateEnabledParticleRate += instance.Rate",
    "        end",
    "    elseif instance:IsA(\"Beam\") and instance.Enabled then",
    "        metrics.enabledBeamCount += 1",
    "    elseif instance:IsA(\"Trail\") and instance.Enabled then",
    "        metrics.enabledTrailCount += 1",
    "    end",
    "    if instance:IsA(\"PointLight\") or instance:IsA(\"SpotLight\") or instance:IsA(\"SurfaceLight\") then",
    "        metrics.lightCount += 1",
    "    end",
    "    if instance:IsA(\"Sound\") then",
    "        metrics.soundCount += 1",
    "        if instance.IsPlaying then metrics.playingSoundCount += 1 end",
    "    end",
    "    if instance:IsA(\"SurfaceAppearance\") then metrics.surfaceAppearanceCount += 1 end",
    "end",
    "truncated = #stack > 0",
    "local materialCount = 0",
    "for _ in pairs(materials) do materialCount += 1 end",
    "metrics.visitedInstances = visited",
    "metrics.truncated = truncated",
    "metrics.uniqueMaterialCount = materialCount",
    "metrics.streamingEnabled = Workspace.StreamingEnabled",
    "return HttpService:JSONEncode({ scope = scope:GetFullName(), metrics = metrics })",
  ].join("\n");
}

function buildExecuteArguments(
  tool: Tool,
  studioId: string,
  source: string,
): { args?: Record<string, unknown>; error?: string } {
  const parsed = parseToolInputSchema(tool.inputSchema);
  if (parsed.state !== "ok") {
    return { error: `Studio's execute_luau schema is ${parsed.state}; refusing to guess its arguments.` };
  }
  const names = Object.keys(parsed.properties);
  const studioKey = names.find((name) => name === "studio_id" || name === "studioId");
  const sourceKey = names.find((name) => ["code", "source", "luau"].includes(name));
  if (!studioKey || !sourceKey) {
    return {
      error: "Studio's execute_luau schema does not expose a recognized target and source field; refusing to guess arguments.",
    };
  }

  const args: Record<string, unknown> = {
    [studioKey]: studioId,
    [sourceKey]: source,
  };
  const datamodelKey = names.find((name) => name === "datamodel_type" || name === "datamodelType");
  if (datamodelKey) {
    const schema = parsed.properties[datamodelKey];
    const values =
      isRecord(schema) && Array.isArray(schema.enum)
        ? schema.enum.filter((entry): entry is string => typeof entry === "string")
        : [];
    if (!values.includes("Edit")) {
      return {
        error: "Studio's execute_luau schema does not advertise the Edit datamodel; the diagnostic was not run.",
      };
    }
    args[datamodelKey] = "Edit";
  }

  const supplied = new Set([studioKey, sourceKey, ...(datamodelKey ? [datamodelKey] : [])]);
  const unsupportedRequired = parsed.requiredArgs.filter((name) => !supplied.has(name));
  if (unsupportedRequired.length > 0) {
    return {
      error: `Studio's execute_luau schema requires additional fields (${unsupportedRequired.join(", ")}); refusing to invent values.`,
    };
  }
  try {
    const validation = compileToolInputSchema(tool.inputSchema).validate(args);
    if (!validation.valid) {
      return {
        error: `The read-only diagnostic does not satisfy Studio's execute_luau schema: ${validation.errorMessage ?? "invalid arguments"}`,
      };
    }
  } catch (cause) {
    return {
      error: `Studio's execute_luau schema could not be validated: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
  return { args };
}

export function canAnalyzeVisualPerformance(studioTools: readonly Tool[]): boolean {
  const executeTool = studioTools.find((tool) => tool.name === "execute_luau");
  return (
    executeTool !== undefined &&
    buildExecuteArguments(executeTool, "schema-validation", readOnlyProbeLuau("Workspace")).args !==
      undefined
  );
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const starts = [text.indexOf("{"), text.indexOf("[")].filter((index) => index > 0);
    if (starts.length === 0) return null;
    try {
      return JSON.parse(text.slice(Math.min(...starts)));
    } catch {
      return null;
    }
  }
}

function findMetricsPayload(value: unknown, depth = 0): Record<string, unknown> | null {
  if (!isRecord(value) || depth > 3) return null;
  if (typeof value.scope === "string" && isRecord(value.metrics)) return value;
  for (const key of ["result", "output", "data", "value"]) {
    const nested = value[key];
    const parsed = typeof nested === "string" ? parseJsonText(nested) : nested;
    const found = findMetricsPayload(parsed, depth + 1);
    if (found) return found;
  }
  return null;
}

function parseProbeResult(result: CallToolResult): {
  scope: string;
  metrics: PerformanceMetrics;
} | null {
  const text = result.content
    .filter((part): part is Extract<(typeof result.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  if (!text) return null;

  const parsed = parseJsonText(text);
  const value = typeof parsed === "string" ? parseJsonText(parsed) : parsed;
  const payload = findMetricsPayload(value);
  if (!payload || typeof payload.scope !== "string" || !isRecord(payload.metrics)) return null;
  const metrics = payload.metrics;
  if (!isPerformanceMetrics(metrics)) return null;
  return { scope: payload.scope, metrics };
}

export async function analyzeVisualPerformance(
  args: Record<string, unknown>,
  studioTools: readonly Tool[],
  callTool: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>,
  baseline?: PerformanceSnapshot,
): Promise<CallToolResult> {
  const allowed = new Set(["studio_id", "quality_profile", "scope_path"]);
  if (Object.keys(args).some((key) => !allowed.has(key))) {
    return errorResult("Only studio_id, quality_profile, and scope_path are accepted.");
  }
  if (
    typeof args.studio_id !== "string" ||
    args.studio_id.trim().length === 0 ||
    args.studio_id !== args.studio_id.trim() ||
    args.studio_id.length > 512
  ) {
    return errorResult("studio_id must be the exact selected Studio key.");
  }
  const requestedProfile = args.quality_profile ?? "BALANCED";
  if (typeof requestedProfile !== "string") {
    return errorResult(`quality_profile must be one of ${VISUAL_QUALITY_PROFILES.join(", ")}.`);
  }
  const qualityProfile = VISUAL_QUALITY_PROFILES.find((profile) => profile === requestedProfile);
  if (!qualityProfile) {
    return errorResult(`quality_profile must be one of ${VISUAL_QUALITY_PROFILES.join(", ")}.`);
  }
  const scopePath = args.scope_path === undefined ? "Workspace" : args.scope_path;
  if (!validatePath(scopePath)) {
    return errorResult(
      "scope_path must be Workspace or a dot-separated Workspace path using identifier-style instance names.",
    );
  }
  const executeTool = studioTools.find((tool) => tool.name === "execute_luau");
  if (!executeTool) {
    return errorResult("The selected Studio does not advertise execute_luau; no performance probe was run.");
  }

  const execution = buildExecuteArguments(
    executeTool,
    args.studio_id,
    readOnlyProbeLuau(scopePath),
  );
  if (!execution.args) return errorResult(execution.error ?? "Could not safely build diagnostic arguments.");

  const result = await callTool("execute_luau", execution.args);
  if (result.isError === true) return result;
  const observed = parseProbeResult(result);
  if (!observed) {
    return errorResult(
      "Studio accepted the read-only performance probe but returned no parseable metrics; no report is being marked successful.",
    );
  }

  const targets = VISUAL_PERFORMANCE_TARGETS[qualityProfile];
  const warnings: string[] = [];
  if (observed.metrics.truncated) {
    warnings.push("The scope exceeded the probe's 200,000-instance inspection cap; counts are incomplete.");
  }
  if (observed.metrics.partCount > targets.partsPerSection) {
    warnings.push(
      `The scope contains ${observed.metrics.partCount} parts, above the ${targets.partsPerSection} ${qualityProfile} per-section target; verify the scope contains only the generated section before optimizing.`,
    );
  }
  if (observed.metrics.enabledParticleEmitterCount > targets.enabledParticleEmitters) {
    warnings.push(
      `${observed.metrics.enabledParticleEmitterCount} particle emitters are enabled, above the ${targets.enabledParticleEmitters} ${qualityProfile} target.`,
    );
  }
  if (observed.metrics.aggregateEnabledParticleRate > targets.particleRate) {
    warnings.push(
      `Enabled particle rate totals ${observed.metrics.aggregateEnabledParticleRate}, above the ${targets.particleRate} ${qualityProfile} target.`,
    );
  }
  if (observed.metrics.unanchoredPartCount > 0) {
    warnings.push(
      `${observed.metrics.unanchoredPartCount} unanchored parts were observed; inspect whether they are intentional gameplay physics.`,
    );
  }

  const observedAt = new Date().toISOString();
  const comparableBaseline =
    baseline?.studioId === args.studio_id && baseline.scope === observed.scope
      ? baseline
      : undefined;
  const comparison = comparableBaseline
    ? {
        status: "compared" as const,
        scope: observed.scope,
        baselineObservedAt: comparableBaseline.observedAt,
        currentObservedAt: observedAt,
        counts: Object.fromEntries(
          PERFORMANCE_NUMBER_FIELDS.map((field) => [
            field,
            {
              before: comparableBaseline.metrics[field],
              after: observed.metrics[field],
              delta: observed.metrics[field] - comparableBaseline.metrics[field],
            },
          ]),
        ),
        measuredRegressions: MEASURED_REGRESSION_FIELDS.flatMap((field) =>
          observed.metrics[field] > comparableBaseline.metrics[field]
            ? [
                {
                  metric: field,
                  before: comparableBaseline.metrics[field],
                  after: observed.metrics[field],
                  delta: observed.metrics[field] - comparableBaseline.metrics[field],
                },
              ]
            : [],
        ),
      }
    : {
        status: "no_comparable_baseline" as const,
        reason:
          "No earlier successful measurement for this exact Studio and scope is available in this BloxBot session.",
      };

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            readOnly: true,
            qualityProfile,
            scope: observed.scope,
            observedAt,
            metrics: observed.metrics,
            comparison,
            heuristicTargets: {
              ...targets,
              scopeNote: "Guidance targets for a generated section, not Roblox platform limits.",
            },
            warnings,
            limitations: [
              "Comparison baselines are in-memory observations from the same Studio/scope in this BloxBot session; they are not persisted across restarts.",
              "Measured count increases are regression signals for review, not proof of slower runtime performance.",
              "Roblox runtime inspection does not expose triangle counts, draw calls, texture dimensions, or active event-connection counts.",
              "Script-container count is not a count of currently executing scripts.",
              "StreamingEnabled is reported from Workspace; streaming compatibility still requires playtesting.",
              "This report does not modify, simplify, publish, or upload any content.",
            ],
          },
          null,
          2,
        ),
      },
    ],
  };
}

export function performanceSnapshotFromResult(
  studioId: string,
  result: CallToolResult,
): PerformanceSnapshot | null {
  if (result.isError === true || !studioId.trim()) return null;
  const text = result.content
    .filter((part): part is Extract<(typeof result.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  if (!text) return null;
  try {
    const report: unknown = JSON.parse(text);
    if (
      !isRecord(report) ||
      typeof report.scope !== "string" ||
      typeof report.observedAt !== "string" ||
      !Number.isFinite(Date.parse(report.observedAt)) ||
      !isRecord(report.metrics) ||
      !isPerformanceMetrics(report.metrics)
    ) {
      return null;
    }
    return {
      studioId,
      scope: report.scope,
      observedAt: report.observedAt,
      metrics: report.metrics,
    };
  } catch {
    return null;
  }
}
