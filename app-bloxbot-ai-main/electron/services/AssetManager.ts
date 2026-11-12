import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, extname, join, parse } from "node:path";

import { Schema } from "effect";

import {
  type AssetManagerStatus,
  AssetManagerSystemSchema,
  type AssetTask,
  AssetTaskSchema,
  type AssetImportResult,
  AssetImportResultSchema,
  type AssetVersion,
  AssetVersionSchema,
  type AssetRecord,
  AssetRecordSchema,
  type WorldArea,
  WorldAreaSchema,
} from "../../src/types/desktop";

const STARTUP_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 10_000;
const AGENT_IDS = [
  "world-ai",
  "3d-ai",
  "character-ai",
  "gameplay-ai",
  "graphics-ai",
  "animation-ai",
  "audio-ai",
  "vfx-ai",
  "ui-ai",
  "scripting-ai",
  "qa-ai",
  "optimization-ai",
] as const;

interface AssetManagerOptions {
  projectRoot: string;
  resourcesPath: string;
  isPackaged: boolean;
  userDataDirectory: string;
}

interface TaskRequest {
  kind: string;
  name: string;
  parameters?: Record<string, unknown>;
  priority?: number;
  depends_on?: readonly string[];
}

interface AgentTaskRequest {
  name: string;
  input?: Record<string, unknown>;
  depends_on?: readonly string[];
}

function boundedText(value: string, limit = 500): string {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, limit);
}

async function available(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function findFreeLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("Could not allocate a loopback port for the Asset Manager.");
  }
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function waitForChildClose(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.removeListener("close", onClose);
      resolve(false);
    }, timeoutMs);
    const onClose = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("close", onClose);
  });
}

export class AssetManagerService {
  private child: ChildProcess | null = null;
  private token: string | null = null;
  private baseUrl: string | null = null;
  private startupError: string | null = null;
  private startPromise: Promise<AssetManagerStatus> | null = null;
  private ready = false;
  private stopping = false;

  constructor(private readonly options: AssetManagerOptions) {}

  async status(): Promise<AssetManagerStatus> {
    const pythonAvailable = (await this.pythonCandidates()).length > 0;
    if (process.platform !== "win32") {
      return {
        state: "unsupported",
        message: "The packaged service setup currently supports Windows only.",
        pythonAvailable,
      };
    }
    if (this.startupError) {
      return { state: "unavailable", message: this.startupError, pythonAvailable };
    }
    if (this.child && this.baseUrl && this.ready) {
      return { state: "running", message: `Running locally at ${this.baseUrl}.`, pythonAvailable };
    }
    if (this.startPromise) {
      return { state: "starting", message: "Starting the local service.", pythonAvailable };
    }
    return {
      state: "stopped",
      message: pythonAvailable
        ? "Stopped. Start the local service when you need asset tasks."
        : "Python dependencies are not installed. Run setup.bat from the application resources folder.",
      pythonAvailable,
    };
  }

  async start(): Promise<AssetManagerStatus> {
    if (this.startPromise) return this.startPromise;
    if (this.child && this.baseUrl) return this.status();
    this.startupError = null;
    this.startPromise = this.startService();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async stop(): Promise<AssetManagerStatus> {
    const child = this.child;
    if (!child) return this.status();
    this.stopping = true;
    let shutdownError: string | null = null;
    try {
      if (this.baseUrl && this.token) {
        try {
          await this.fetchJson(
            "/api/v1/shutdown",
            { method: "POST" },
            Schema.Struct({ status: Schema.String }),
          );
        } catch (error) {
          shutdownError = error instanceof Error ? boundedText(error.message) : "Shutdown request failed.";
        }
      }
      let closed = await waitForChildClose(child, 4_000);
      if (!closed) {
        child.kill();
        closed = await waitForChildClose(child, 1_000);
      }
      const forced = !closed;
      return {
        state: "stopped",
        message: forced
          ? `Local Asset Manager required forced termination.${shutdownError ? ` ${shutdownError}` : ""}`
          : "Local Asset Manager stopped gracefully.",
        pythonAvailable: (await this.pythonCandidates()).length > 0,
      };
    } finally {
      this.child = null;
      this.baseUrl = null;
      this.token = null;
      this.ready = false;
      this.stopping = false;
    }
  }

  async dispose(): Promise<void> {
    await this.stop();
  }

  async getSystem() {
    return this.fetchJson("/api/v1/system", {}, AssetManagerSystemSchema);
  }

  async listTasks(): Promise<readonly AssetTask[]> {
    return this.fetchJson("/api/v1/tasks?limit=100", {}, Schema.Array(AssetTaskSchema));
  }

  async getTask(taskId: string): Promise<AssetTask> {
    const id = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)),
    )(taskId);
    return this.fetchJson(`/api/v1/tasks/${id}`, {}, AssetTaskSchema);
  }

  async listRecoverableTasks(): Promise<readonly AssetTask[]> {
    return this.fetchJson(
      "/api/v1/tasks/recoverable?limit=100",
      {},
      Schema.Array(AssetTaskSchema),
    );
  }

  async resumeTask(taskId: string): Promise<AssetTask> {
    const id = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)),
    )(taskId);
    return this.fetchJson(
      `/api/v1/tasks/${id}/resume`,
      { method: "POST" },
      AssetTaskSchema,
    );
  }

  async listWorldAreas(): Promise<readonly WorldArea[]> {
    return this.fetchJson("/api/v1/world/areas?limit=100", {}, Schema.Array(WorldAreaSchema));
  }

  async getWorldArea(areaKey: string): Promise<WorldArea> {
    const key = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), Schema.maxLength(64)),
    )(areaKey);
    return this.fetchJson(
      `/api/v1/world/areas/${key}`,
      {},
      WorldAreaSchema,
    );
  }

  async getAssetHistory(assetId: string): Promise<readonly AssetVersion[]> {
    const id = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)),
    )(assetId);
    return this.fetchJson(
      `/api/v1/assets/${id}/history`,
      {},
      Schema.Array(AssetVersionSchema),
    );
  }

  async createTask(input: TaskRequest): Promise<AssetTask> {
    const request = await Schema.decodeUnknownPromise(
      Schema.Struct({
        kind: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(32)),
        name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(64)),
        parameters: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
        priority: Schema.optional(Schema.Number.pipe(Schema.int(), Schema.between(-10, 10))),
        depends_on: Schema.optional(
          Schema.Array(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/))).pipe(Schema.maxItems(16)),
        ),
      }),
    )(input);
    return this.fetchJson(
      "/api/v1/tasks",
      { method: "POST", body: JSON.stringify(request) },
      AssetTaskSchema,
    );
  }

  async createAgentTask(agentId: string, input: AgentTaskRequest): Promise<AssetTask> {
    const id = await Schema.decodeUnknownPromise(Schema.Literal(...AGENT_IDS))(agentId);
    const request = await Schema.decodeUnknownPromise(
      Schema.Struct({
        name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(64)),
        input: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
        depends_on: Schema.optional(
          Schema.Array(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/))).pipe(Schema.maxItems(16)),
        ),
      }),
    )(input);
    return this.fetchJson(
      `/api/v1/agents/${id}/tasks`,
      { method: "POST", body: JSON.stringify(request) },
      AssetTaskSchema,
    );
  }

  async cancelTask(taskId: string): Promise<AssetTask> {
    const id = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)),
    )(taskId);
    return this.fetchJson(`/api/v1/tasks/${id}`, { method: "DELETE" }, AssetTaskSchema);
  }

  async listAssets(): Promise<readonly AssetRecord[]> {
    return this.fetchJson("/api/v1/assets?limit=100", {}, Schema.Array(AssetRecordSchema));
  }

  async importAsset(filePath: string): Promise<AssetImportResult> {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || fileStat.size > 20 * 1024 * 1024) {
      throw new Error("Choose a regular asset file no larger than 20 MiB.");
    }
    const fileName = basename(filePath);
    const extension = extname(fileName).toLowerCase();
    const name =
      parse(fileName).name.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").slice(0, 64) ||
      "Imported asset";
    const contents = await readFile(filePath);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(contents)]), fileName);
    const query = new URLSearchParams({ name, kind: `import-${extension.slice(1) || "asset"}` });
    return this.fetchJson(
      `/api/v1/assets/import?${query}`,
      { method: "POST", body: form },
      AssetImportResultSchema,
    );
  }

  async readAssetContent(assetId: string): Promise<{ fileName: string; contents: Uint8Array }> {
    const id = await Schema.decodeUnknownPromise(
      Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/)),
    )(assetId);
    if (!this.baseUrl || !this.token || !this.child) {
      throw new Error("The local Asset Manager is not running. Start it before exporting an asset.");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(new URL(`/api/v1/assets/${id}/content`, this.baseUrl), {
        headers: { "X-BloxBot-Token": this.token },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Local service could not export this asset (HTTP ${response.status}).`);
      }
      const contents = new Uint8Array(await response.arrayBuffer());
      if (contents.byteLength > 20 * 1024 * 1024) {
        throw new Error("Asset exceeds the 20 MiB export limit.");
      }
      const fileName = response.headers.get("content-disposition")?.match(/filename="?([^";]+)"?/i)?.[1];
      if (!fileName || basename(fileName) !== fileName) {
        throw new Error("Local service returned an invalid asset filename.");
      }
      return { fileName, contents };
    } catch (error) {
      if (controller.signal.aborted) throw new Error("The local service request timed out.");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async pythonCandidates(): Promise<string[]> {
    if (process.platform !== "win32") return [];
    const paths = [
      ...(process.env.LOCALAPPDATA
        ? [
            join(
              process.env.LOCALAPPDATA,
              "BloxBot",
              "asset-manager-python",
              "Scripts",
              "python.exe",
            ),
          ]
        : []),
      join(this.options.projectRoot, "asset_manager", ".venv", "Scripts", "python.exe"),
    ];
    const valid: string[] = [];
    for (const path of paths) {
      if (await available(path)) valid.push(path);
    }
    return valid;
  }

  private serviceRoot(): string {
    return this.options.isPackaged
      ? join(this.options.resourcesPath, "asset_manager", "..")
      : this.options.projectRoot;
  }

  private async startService(): Promise<AssetManagerStatus> {
    if (process.platform !== "win32") {
      return {
        state: "unsupported",
        message: "The packaged service setup currently supports Windows only.",
        pythonAvailable: false,
      };
    }
    try {
      const [python, port] = await Promise.all([
        this.pythonCandidates().then((candidates) => candidates[0]),
        findFreeLoopbackPort(),
      ]);
      if (!python) {
        throw new Error("Python service dependencies are missing. Run setup.bat, then retry.");
      }
      const root = this.serviceRoot();
      if (!(await available(join(root, "asset_manager", "api.py")))) {
        throw new Error("The Asset Manager service files are missing from this installation.");
      }
      const dataDirectory = join(this.options.userDataDirectory, "asset-manager");
      await mkdir(dataDirectory, { recursive: true });
      const token = randomBytes(32).toString("hex");
      const baseUrl = `http://127.0.0.1:${port}`;
      const child = spawn(
        python,
        ["-m", "asset_manager"],
        {
          cwd: root,
          windowsHide: true,
          stdio: ["ignore", "ignore", "pipe"],
          env: {
            ...process.env,
            BLOXBOT_ASSET_HOME: dataDirectory,
            BLOXBOT_ASSET_TOKEN: token,
            BLOXBOT_ASSET_PORT: String(port),
          },
        },
      );
      this.child = child;
      this.token = token;
      this.baseUrl = baseUrl;
      this.ready = false;
      this.stopping = false;
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = boundedText(stderr + chunk.toString(), 2000).replaceAll(token, "[redacted]");
      });
      child.once("error", (error) => {
        if (this.child !== child) return;
        this.startupError = `Could not launch the local service: ${boundedText(error.message)}`;
        this.child = null;
        this.token = null;
        this.baseUrl = null;
        this.ready = false;
      });
      child.once("close", (code) => {
        if (this.child !== child) return;
        if (!this.stopping) {
          const details = boundedText(stderr).replaceAll(token, "[redacted]");
          this.startupError = `The local service exited unexpectedly (code ${String(code)}).${details ? ` ${details}` : ""}`;
        }
        this.child = null;
        this.token = null;
        this.baseUrl = null;
        this.ready = false;
      });

      const deadline = Date.now() + STARTUP_TIMEOUT_MS;
      let lastError = "Health check has not responded.";
      while (Date.now() < deadline) {
        if (this.child !== child) throw new Error(this.startupError ?? "The local service exited during startup.");
        try {
          const health = await this.fetchJsonAt(
            baseUrl,
            "/health",
            null,
            {},
            Schema.Struct({
              status: Schema.Literal("ok"),
              free_only: Schema.Literal(true),
            }),
          );
          if (health.status === "ok") {
            this.ready = true;
            return {
              state: "running",
              message: `Free-only local service ready at ${baseUrl}.`,
              pythonAvailable: true,
            };
          }
        } catch (error) {
          lastError = error instanceof Error ? boundedText(error.message) : "Health check failed.";
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error(`Local service did not become ready: ${lastError}`);
    } catch (error) {
      this.startupError = error instanceof Error ? boundedText(error.message) : "Local service startup failed.";
      const child = this.child;
      this.stopping = true;
      if (child) {
        child.kill();
        await waitForChildClose(child, 1_000);
      }
      this.child = null;
      this.token = null;
      this.baseUrl = null;
      this.ready = false;
      this.stopping = false;
      return this.status();
    }
  }

  private async fetchJson<A, I>(
    path: string,
    init: RequestInit,
    schema: Schema.Schema<A, I>,
  ): Promise<A> {
    if (!this.baseUrl || !this.token || !this.child) {
      throw new Error("The local Asset Manager is not running. Start it before submitting a task.");
    }
    return this.fetchJsonAt(this.baseUrl, path, this.token, init, schema);
  }

  private async fetchJsonAt<A, I>(
    baseUrl: string,
    path: string,
    token: string | null,
    init: RequestInit,
    schema: Schema.Schema<A, I>,
  ): Promise<A> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(new URL(path, baseUrl), {
        ...init,
        signal: controller.signal,
        headers: {
          ...(token ? { "X-BloxBot-Token": token } : {}),
          ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
      });
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(`Local service returned a non-JSON response (HTTP ${response.status}).`);
      }
      if (!response.ok) {
        const detail =
          body !== null && typeof body === "object" && "detail" in body && typeof body.detail === "string"
            ? body.detail
            : `HTTP ${response.status}`;
        throw new Error(`Local service request failed: ${boundedText(detail)}`);
      }
      return await Schema.decodeUnknownPromise(schema)(body);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error("The local service request timed out.");
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
