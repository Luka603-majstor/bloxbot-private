import { Schema } from "effect";

import { StudioTargetSchema } from "./studioTarget";

/**
 * Whether a capability can be used right now. These describe what Studio's MCP
 * server actually advertised during discovery — nothing is assumed.
 */
export const VisualToolStatusSchema = Schema.Literal(
  "available",
  "unavailable",
  "unsupported",
  "requires_permission",
  "connection_error",
  "generation_running",
);

export type VisualToolStatus = typeof VisualToolStatusSchema.Type;

export const VisualToolCategorySchema = Schema.Literal(
  "core",
  "studio",
  "assets",
  "generation3d",
  "character",
  "documentation",
  "open_cloud",
  "other",
);

export type VisualToolCategory = typeof VisualToolCategorySchema.Type;

/** Whether the tool's advertised input schema could be read for the report. */
export const VisualToolSchemaStateSchema = Schema.Literal("ok", "missing", "malformed");

export type VisualToolSchemaState = typeof VisualToolSchemaStateSchema.Type;

export const VisualToolCapabilitySchema = Schema.Struct({
  name: Schema.String,
  /** The server-provided description, empty for catalog entries Studio didn't advertise. */
  description: Schema.String,
  /** MCP server identity that advertised this tool. */
  serverIdentity: Schema.String,
  /** The exact input schema returned by tools/list; null for catalog-only entries. */
  inputSchema: Schema.NullOr(Schema.Unknown),
  category: VisualToolCategorySchema,
  status: VisualToolStatusSchema,
  /** True when the tool came from tools/list rather than the known catalog. */
  discovered: Schema.Boolean,
  schemaState: VisualToolSchemaStateSchema,
  requiredArgs: Schema.Array(Schema.String),
  optionalArgs: Schema.Array(Schema.String),
  /** Most recent error text seen for this tool, when a call failed. */
  lastError: Schema.NullOr(Schema.String),
});

export type VisualToolCapability = typeof VisualToolCapabilitySchema.Type;

export const VisualCategorySummarySchema = Schema.Struct({
  id: VisualToolCategorySchema,
  label: Schema.String,
  total: Schema.Number,
  /** Tools usable right now: available, or a generation already running. */
  usable: Schema.Number,
});

export type VisualCategorySummary = typeof VisualCategorySummarySchema.Type;

export const VisualGenerationJobSchema = Schema.Struct({
  id: Schema.String,
  tool: Schema.String,
  category: VisualToolCategorySchema,
  status: Schema.Literal("running", "completed", "failed"),
  startedAt: Schema.Number,
  finishedAt: Schema.NullOr(Schema.Number),
  studioId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});

export type VisualGenerationJob = typeof VisualGenerationJobSchema.Type;

export const VisualEngineReportSchema = Schema.Struct({
  /** The MCP helper's connection state, same values as StudioMcpStatus. */
  studioMcp: Schema.Literal("starting", "connected", "not_installed", "unavailable"),
  studios: Schema.Array(StudioTargetSchema),
  /** Set when the Studio instance list couldn't be read. */
  studiosError: Schema.NullOr(Schema.String),
  /** Set when tools/list itself failed. */
  toolsError: Schema.NullOr(Schema.String),
  tools: Schema.Array(VisualToolCapabilitySchema),
  categories: Schema.Array(VisualCategorySummarySchema),
  generationJobs: Schema.Array(VisualGenerationJobSchema),
  services: Schema.Struct({
    assetManager: Schema.Literal("stopped", "starting", "running", "unavailable", "unsupported"),
    blender: Schema.Struct({
      available: Schema.Boolean,
      version: Schema.NullOr(Schema.String),
      reason: Schema.NullOr(Schema.String),
    }),
    /** The Asset Manager's agent pipeline, which includes the animation agent. */
    animationWorkflow: Schema.Boolean,
  }),
  discoveredAt: Schema.Number,
});

export type VisualEngineReport = typeof VisualEngineReportSchema.Type;
