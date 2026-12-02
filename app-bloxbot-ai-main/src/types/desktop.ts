import { Schema } from "effect";
import type {
  ExplorerDetailsRequest,
  ExplorerEdit,
  ExplorerEditResult,
  ExplorerNodeDetails,
  ExplorerSyncRequest,
  ExplorerSyncResult,
  ExplorerTreeUpdate,
} from "../lib/explorer";
import type { AdaptiveSystemReport } from "./adaptive";
import {
  type StudioTargetDiscovery,
  StudioTargetSchema,
  type StudioTargetSelection,
} from "./studioTarget";
import type { VisualEngineReport } from "./visualEngine";

const MutableStrings = Schema.mutable(Schema.Array(Schema.String));

export const ThemePreferenceSchema = Schema.Literal("light", "dark", "system");
export const DetailedAnalyticsPreferenceSchema = Schema.Literal("unset", "enabled", "disabled");

export type ThemePreference = typeof ThemePreferenceSchema.Type;

export const NotificationKindsSchema = Schema.Struct({
  finished: Schema.Boolean,
  waiting: Schema.Boolean,
  failed: Schema.Boolean,
  app: Schema.Boolean,
});

export type NotificationKinds = typeof NotificationKindsSchema.Type;

export const AppConfigSchema = Schema.mutable(
  Schema.Struct({
    lastModel: Schema.NullOr(Schema.String),
    hiddenModels: MutableStrings,
    theme: ThemePreferenceSchema,
    detailedAnalytics: DetailedAnalyticsPreferenceSchema,
    // Highest analytics policy notice the user has seen; 0 predates the opt-out model.
    analyticsNoticeVersion: Schema.Number,
    studioTargetsBySession: Schema.Record({ key: Schema.String, value: StudioTargetSchema }),
    // Only for people who haven't chosen kinds yet: off here means every kind starts off.
    systemNotifications: Schema.Boolean,
    notificationKinds: Schema.NullOr(NotificationKindsSchema),
    notificationSound: Schema.Boolean,
    notificationsOffered: Schema.Boolean,
    // What the user wrote in Settings; null follows BloxBot's default as it changes.
    systemPrompt: Schema.NullOr(Schema.String),
    promptsSent: Schema.Number,
    starCalloutShown: Schema.Boolean,
  }),
);

export type AppConfig = typeof AppConfigSchema.Type;

export const DEFAULT_APP_CONFIG: AppConfig = {
  lastModel: null,
  hiddenModels: [],
  theme: "system",
  detailedAnalytics: "unset",
  analyticsNoticeVersion: 0,
  studioTargetsBySession: {},
  systemNotifications: true,
  notificationKinds: null,
  notificationSound: true,
  notificationsOffered: false,
  systemPrompt: null,
  promptsSent: 0,
  starCalloutShown: false,
};

export const AppConfigPatchSchema = Schema.partial(AppConfigSchema);

export const OpenCodeInfoSchema = Schema.mutable(
  Schema.Struct({
    authorization: Schema.String,
    port: Schema.Number.pipe(Schema.int(), Schema.between(1, 65_535)),
    workspace: Schema.String,
  }),
);

export type OpenCodeInfo = typeof OpenCodeInfoSchema.Type;

export type OpenCodeStartupProgress =
  | { phase: "checking" }
  | {
      phase: "downloading";
      downloadedBytes: number;
      totalBytes: number | null;
      bytesPerSecond: number;
    }
  | { phase: "verifying" }
  | { phase: "installing" }
  | { phase: "starting" };

export const InstructionFileSchema = Schema.Struct({
  path: Schema.String,
  scope: Schema.Literal("global", "project"),
  chars: Schema.Number,
  content: Schema.String,
});

export type InstructionFile = typeof InstructionFileSchema.Type;

export const UpdateInfoSchema = Schema.mutable(
  Schema.Struct({
    version: Schema.String,
    body: Schema.NullOr(Schema.String),
  }),
);

export type UpdateInfo = typeof UpdateInfoSchema.Type;

/**
 * Whether BloxBot could start Roblox Studio's MCP helper. `not_installed` means the helper
 * isn't on this computer, `unavailable` means it started but closed before it connected.
 */
export const StudioMcpStatusSchema = Schema.Struct({
  state: Schema.Literal("starting", "connected", "not_installed", "unavailable"),
});

export type StudioMcpStatus = typeof StudioMcpStatusSchema.Type;

export const AssetManagerStatusSchema = Schema.Struct({
  state: Schema.Literal("stopped", "starting", "running", "unavailable", "unsupported"),
  message: Schema.String,
  pythonAvailable: Schema.Boolean,
});
export type AssetManagerStatus = typeof AssetManagerStatusSchema.Type;

export const LiveBlenderMcpStatusSchema = Schema.Struct({
  state: Schema.Literal("disconnected", "connecting", "connected", "unavailable"),
  blenderVersion: Schema.NullOr(Schema.String),
  toolCount: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
  toolNames: Schema.Array(Schema.String),
  message: Schema.String,
});
export type LiveBlenderMcpStatus = typeof LiveBlenderMcpStatusSchema.Type;

export const AssetTaskSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  name: Schema.String,
  status: Schema.Literal("queued", "running", "interrupted", "completed", "failed", "cancelled"),
  progress: Schema.Number,
  message: Schema.String,
  route: Schema.NullOr(Schema.String),
  agent_id: Schema.NullOr(Schema.String),
  depends_on: Schema.Array(Schema.String),
  result: Schema.NullOr(Schema.Unknown),
  error: Schema.NullOr(Schema.String),
  request: Schema.NullOr(Schema.Unknown),
  resumable: Schema.Boolean,
  checkpoint: Schema.NullOr(
    Schema.Struct({
      task_id: Schema.String,
      sequence: Schema.Number,
      progress: Schema.Number,
      message: Schema.String,
      created_at: Schema.String,
    }),
  ),
  checkpoints: Schema.Array(
    Schema.Struct({
      task_id: Schema.String,
      sequence: Schema.Number,
      progress: Schema.Number,
      message: Schema.String,
      created_at: Schema.String,
      valid: Schema.Boolean,
    }),
  ),
  created_at: Schema.String,
  updated_at: Schema.String,
});
export type AssetTask = typeof AssetTaskSchema.Type;

export const WorldAreaSchema = Schema.Struct({
  area_key: Schema.String,
  task_id: Schema.String,
  name: Schema.String,
  theme: Schema.String,
  status: Schema.Literal("planning", "planned", "failed", "cancelled"),
  blueprint_asset_id: Schema.NullOr(Schema.String),
  blockout_asset_id: Schema.NullOr(Schema.String),
  blueprint: Schema.NullOr(Schema.Unknown),
  error: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});
export type WorldArea = typeof WorldAreaSchema.Type;

export const AssetRecordSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.String,
  version: Schema.Number,
  sha256: Schema.String,
  media_type: Schema.String,
  file_name: Schema.String,
  size_bytes: Schema.Number,
  metadata: Schema.Unknown,
  created_at: Schema.String,
  updated_at: Schema.String,
});
export type AssetRecord = typeof AssetRecordSchema.Type;

export const AssetImportResultSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.String,
  version: Schema.Number,
  sha256: Schema.String,
  media_type: Schema.String,
  file_name: Schema.String,
  size_bytes: Schema.Number,
  metadata: Schema.Unknown,
  created_at: Schema.String,
  updated_at: Schema.String,
  duplicate: Schema.Boolean,
  validation: Schema.Struct({
    valid: Schema.Boolean,
    issues: Schema.Array(Schema.String),
  }),
});
export type AssetImportResult = typeof AssetImportResultSchema.Type;

export const AssetVersionSchema = Schema.Struct({
  version: Schema.Number,
  sha256: Schema.String,
  media_type: Schema.String,
  file_name: Schema.String,
  size_bytes: Schema.Number,
  metadata: Schema.Unknown,
  created_at: Schema.String,
});
export type AssetVersion = typeof AssetVersionSchema.Type;

export const AssetManagerSystemSchema = Schema.Struct({
  free_only: Schema.Boolean,
  remote_providers: Schema.Array(Schema.String),
  ollama: Schema.Struct({
    available: Schema.Boolean,
    models: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        size_bytes: Schema.Number,
        parameter_size: Schema.NullOr(Schema.String),
        quantization: Schema.NullOr(Schema.String),
      }),
    ),
    reason: Schema.String,
  }),
  comfyui: Schema.Struct({
    available: Schema.Boolean,
    models: Schema.Array(Schema.String),
    reason: Schema.String,
    system: Schema.Unknown,
  }),
  blender: Schema.Struct({
    available: Schema.Boolean,
    version: Schema.NullOr(Schema.String),
    path: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  }),
  audacity: Schema.Struct({
    available: Schema.Boolean,
    path: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  }),
  triposr: Schema.Struct({
    available: Schema.Boolean,
    path: Schema.NullOr(Schema.String),
    model: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  }),
  material_maker: Schema.Struct({
    available: Schema.Boolean,
    path: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  }),
  stable_audio: Schema.Struct({
    available: Schema.Boolean,
    python: Schema.NullOr(Schema.String),
    model: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  }),
  cache: Schema.Struct({
    tasks: Schema.Number,
    cache_entries: Schema.Number,
    cache_hits: Schema.Number,
  }),
  storage: Schema.Struct({
    asset_bytes: Schema.Number,
    free_bytes: Schema.Number,
  }),
  hardware: Schema.Unknown,
});
export type AssetManagerSystem = typeof AssetManagerSystemSchema.Type;

/** A main-process error forwarded to the renderer, which reports it through PostHog. */
export interface MainErrorReport {
  source: string;
  name: string;
  message: string;
  stack?: string;
}

export const SystemNotificationSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
});

export type SystemNotification = typeof SystemNotificationSchema.Type;

export interface DesktopApi {
  getAdaptiveSystemReport(): Promise<AdaptiveSystemReport>;
  getAssetManagerStatus(): Promise<AssetManagerStatus>;
  startAssetManager(): Promise<AssetManagerStatus>;
  stopAssetManager(): Promise<AssetManagerStatus>;
  getAssetManagerSystem(): Promise<AssetManagerSystem>;
  listAssetTasks(): Promise<readonly AssetTask[]>;
  listRecoverableAssetTasks(): Promise<readonly AssetTask[]>;
  resumeAssetTask(taskId: string): Promise<AssetTask>;
  listWorldAreas(): Promise<readonly WorldArea[]>;
  getWorldArea(areaKey: string): Promise<WorldArea>;
  getAssetHistory(assetId: string): Promise<readonly AssetVersion[]>;
  getManagedAssetPreview(assetId: string): Promise<string>;
  getManagedAssetModel(assetId: string): Promise<Uint8Array>;
  getLiveBlenderMcpStatus(): Promise<LiveBlenderMcpStatus>;
  connectLiveBlenderMcp(): Promise<LiveBlenderMcpStatus>;
  disconnectLiveBlenderMcp(): Promise<LiveBlenderMcpStatus>;
  importManagedAsset(): Promise<AssetImportResult | null>;
  exportManagedAsset(assetId: string): Promise<boolean>;
  createAssetTask(task: {
    kind: string;
    name: string;
    parameters?: Record<string, unknown>;
    priority?: number;
    depends_on?: string[];
  }): Promise<AssetTask>;
  createAgentTask(
    agentId: string,
    task: {
      name: string;
      input?: Record<string, unknown>;
      depends_on?: string[];
    },
  ): Promise<AssetTask>;
  runRobloxRuntimeTest(studioId: string): Promise<{ verified: boolean; message: string }>;
  cancelAssetTask(taskId: string): Promise<AssetTask>;
  listManagedAssets(): Promise<readonly AssetRecord[]>;
  /** Brings the tree up to date, sending the parts that changed to `onExplorerTreeUpdate`. */
  syncExplorerTree(studioId: string, request: ExplorerSyncRequest): Promise<ExplorerSyncResult>;
  onExplorerTreeUpdate(listener: (update: ExplorerTreeUpdate) => void): () => void;
  /** Null when reading it in the background would have to run a script. */
  getExplorerNodeDetails(
    studioId: string,
    request: ExplorerDetailsRequest,
  ): Promise<ExplorerNodeDetails | null>;
  editExplorerObject(studioId: string, edit: ExplorerEdit): Promise<ExplorerEditResult>;
  rollbackStudioExplorerEdit(studioId: string, changeId: string): Promise<void>;
  rollbackStudioScriptChange(studioId: string, changeId: string): Promise<void>;
  decideStudioAssetInsertion(
    studioId: string,
    assetId: string,
    approved: boolean,
  ): Promise<boolean>;
  listPendingStudioScriptReviews(studioId: string): Promise<readonly StudioScriptChangeReview[]>;
  decideStudioScriptReview(studioId: string, reviewId: string, approved: boolean): Promise<boolean>;
  getStudioBuildPlan(studioId: string): Promise<StudioBuildPlan | null>;
  discoverStudioTargets(): Promise<StudioTargetDiscovery>;
  selectStudioTarget(targetKey: string): Promise<StudioTargetSelection>;
  getOpenCodeInfo(): Promise<OpenCodeInfo>;
  /** The folder OpenCode installs into, for antivirus exclusions. Null outside the desktop app. */
  getOpenCodeInstallFolder(): Promise<string | null>;
  getStudioMcpStatus(): Promise<StudioMcpStatus>;
  /** Discovered Roblox Studio MCP capabilities for the Visual Intelligence view. */
  getVisualEngineReport(): Promise<VisualEngineReport>;
  onOpenCodeStartupProgress(listener: (progress: OpenCodeStartupProgress) => void): () => void;
  getVersion(): Promise<string>;
  getInstructionFiles(): Promise<readonly InstructionFile[]>;
  /** BloxBot's AGENTS.md, which is empty until the user writes something. */
  readInstructions(): Promise<string>;
  saveInstructions(text: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  showSystemNotification(notification: SystemNotification): Promise<boolean>;
  onSystemNotificationClick(listener: (id: string) => void): () => void;
  /** Opens the page where the system lets people allow BloxBot's notifications. */
  openNotificationSettings(): Promise<void>;
  loadConfig(): Promise<AppConfig>;
  patchConfig(patch: Partial<AppConfig>): Promise<void>;
  setSystemPrompt(systemPrompt: string | null): Promise<void>;
  checkForUpdate(): Promise<UpdateInfo | null>;
  installUpdate(): Promise<void>;
  relaunch(): Promise<void>;
  /**
   * Receives errors from the main process so the renderer can report them. Subscribing
   * tells the main process the window is ready, which flushes errors buffered until then.
   */
  onMainError(listener: (report: MainErrorReport) => void): () => void;
}

export interface StudioScriptChangeReview {
  id: string;
  studioId: string;
  path: string;
  action: "created" | "modified";
  summary: string;
  diff: string;
  createdAt: number;
}

export interface StudioBuildPlan {
  projectKey: string;
  tasks: readonly {
    id: string;
    title: string;
    status: "pending" | "in_progress" | "completed";
  }[];
  requiredChecks: readonly string[];
  checkResults: readonly {
    checkId: string;
    toolName: string;
    status: "pass" | "fail" | "not_testable";
    evidence: string;
    recordedAt: number;
  }[];
  updatedAt: number;
}
