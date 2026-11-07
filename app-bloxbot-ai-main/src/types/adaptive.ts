import { Schema } from "effect";

export const AdaptiveProfileSchema = Schema.Literal("low-end", "mid-range", "high-end");
export const AdaptiveRuntimeStateSchema = Schema.Literal(
  "available",
  "not-detected",
  "not-integrated",
);

export const AdaptiveSystemReportSchema = Schema.Struct({
  capturedAt: Schema.String,
  profile: AdaptiveProfileSchema,
  profileRationale: Schema.String,
  cpu: Schema.Struct({
    model: Schema.String,
    cores: Schema.Number,
    speedGhz: Schema.Number,
  }),
  memory: Schema.Struct({
    totalBytes: Schema.Number,
    availableBytes: Schema.Number,
  }),
  gpus: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        vendor: Schema.String,
        model: Schema.String,
        vramBytes: Schema.NullOr(Schema.Number),
        driverVersion: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  disks: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        mount: Schema.String,
        totalBytes: Schema.Number,
        availableBytes: Schema.Number,
      }),
    ),
  ),
  os: Schema.String,
  networkConnected: Schema.Boolean,
  runtimes: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        state: AdaptiveRuntimeStateSchema,
        detail: Schema.String,
      }),
    ),
  ),
  warnings: Schema.mutable(Schema.Array(Schema.String)),
});

export type AdaptiveProfile = typeof AdaptiveProfileSchema.Type;
export type AdaptiveRuntimeState = typeof AdaptiveRuntimeStateSchema.Type;
export type AdaptiveSystemReport = typeof AdaptiveSystemReportSchema.Type;
