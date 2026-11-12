import { randomUUID } from "node:crypto";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { mcpData, mcpError } from "../../studioQueries";
import { compileToolInputSchema } from "../mcp/RobloxToolSchemas";
import type { AssetGenerationJob } from "../planner/VisualPlanTypes";

export type GenerationJobStatus = AssetGenerationJob["status"];

export type ManagedGenerationJob = AssetGenerationJob;

export class GenerationJobManager {
  private readonly jobs = new Map<string, ManagedGenerationJob>();
  private readonly inFlightSignatures = new Map<string, string>(); // promptSignature -> jobId

  constructor(
    private readonly callUpstream: (
      name: string,
      args: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) => Promise<CallToolResult>,
    private readonly getAdvertisedTool: (name: string) => Tool | undefined,
  ) {}

  /**
   * Generates a stable signature for duplicate detection.
   */
  computeSignature(studioId: string, toolName: string, prompt: string): string {
    return `${studioId}::${toolName}::${prompt.trim().toLowerCase()}`;
  }

  getJob(jobId: string): ManagedGenerationJob | undefined {
    return this.jobs.get(jobId);
  }

  getActiveJobs(): ManagedGenerationJob[] {
    return Array.from(this.jobs.values()).filter(
      (job) => job.status === "running" || job.status === "queued",
    );
  }

  getAllJobs(): ManagedGenerationJob[] {
    return Array.from(this.jobs.values()).sort((a, b) => b.startedAt - a.startedAt);
  }

  /**
   * Starts and registers an asynchronous generation job, preventing duplicates.
   */
  async startJob(
    studioId: string,
    toolName: string,
    prompt: string,
    parameters: Record<string, unknown> = {},
    options?: { signal?: AbortSignal },
  ): Promise<ManagedGenerationJob> {
    const signature = this.computeSignature(studioId, toolName, prompt);

    // Prevent duplicate generations if identical request is already running
    const existingJobId = this.inFlightSignatures.get(signature);
    if (existingJobId) {
      const existing = this.jobs.get(existingJobId);
      if (existing && (existing.status === "running" || existing.status === "queued")) {
        return existing;
      }
    }

    const jobId = `gen_${randomUUID().slice(0, 10)}`;
    const job: ManagedGenerationJob = {
      id: jobId,
      studioId,
      toolName,
      parameters: { ...parameters, studio_id: studioId, prompt },
      promptSignature: signature,
      status: "running",
      startedAt: Date.now(),
      finishedAt: null,
      resultPayload: null,
      error: null,
      statusMessage: `Generating with ${toolName} in Studio...`,
    };

    this.jobs.set(jobId, job);
    this.inFlightSignatures.set(signature, jobId);

    // Asynchronously trigger generation tool in Studio without blocking
    void this.executeJobProcess(job, options);

    return job;
  }

  private async executeJobProcess(
    job: ManagedGenerationJob,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    try {
      const result = await this.callUpstream(job.toolName, job.parameters, options);
      const error = mcpError(result);

      if (error) {
        job.status = "failed";
        job.error = error;
        job.finishedAt = Date.now();
        job.statusMessage = `Generation failed: ${error}`;
        this.inFlightSignatures.delete(job.promptSignature);
        return;
      }

      const data = mcpData(result);
      // Check if the server returned an asynchronous job identifier that requires wait_job_finished
      const serverJobId =
        data !== null && typeof data === "object"
          ? (data as Record<string, unknown>).job_id ?? (data as Record<string, unknown>).jobId
          : undefined;

      if (typeof serverJobId === "string" && serverJobId.trim()) {
        job.externalJobId = serverJobId.trim();
        job.statusMessage = `Waiting for Studio job '${serverJobId}' to finish...`;
        await this.pollWaitJobFinished(job, serverJobId.trim(), options);
      } else {
        job.status = "completed";
        job.resultPayload = data;
        job.finishedAt = Date.now();
        job.statusMessage = "Generation completed successfully.";
        this.inFlightSignatures.delete(job.promptSignature);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      job.status = "failed";
      job.error = message;
      job.finishedAt = Date.now();
      job.statusMessage = `Generation failed: ${message}`;
      this.inFlightSignatures.delete(job.promptSignature);
    }
  }

  /**
   * Polls wait_job_finished for tools that return asynchronous job IDs.
   */
  private async pollWaitJobFinished(
    job: ManagedGenerationJob,
    serverJobId: string,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    const waitTool = this.getAdvertisedTool("wait_job_finished");
    const inputSchema = waitTool?.inputSchema;
    if (!inputSchema) {
      this.failJob(
        job,
        "Studio returned an asynchronous job ID, but wait_job_finished was not discovered.",
      );
      return;
    }

    let compiledSchema;
    try {
      compiledSchema = compileToolInputSchema(inputSchema);
    } catch (cause) {
      this.failJob(
        job,
        `The discovered wait_job_finished schema is invalid: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return;
    }

    const properties = schemaProperties(inputSchema);
    const jobIdField = ["job_id", "jobId", "id"].find((key) => key in properties);
    if (!jobIdField) {
      this.failJob(
        job,
        "The discovered wait_job_finished schema has no recognized job-ID field; refusing to guess its arguments.",
      );
      return;
    }
    const waitArgs: Record<string, unknown> = { [jobIdField]: serverJobId };
    if ("studio_id" in properties) waitArgs.studio_id = job.studioId;
    const validation = compiledSchema.validate(waitArgs);
    if (!validation.valid) {
      this.failJob(
        job,
        `Cannot call wait_job_finished with the discovered schema: ${validation.errorMessage ?? "arguments do not match."}`,
      );
      return;
    }

    const maxAttempts = 60; // 60 * 2s = 2 minutes timeout
    let attempt = 0;

    while (attempt < maxAttempts) {
      if (options?.signal?.aborted) {
        job.status = "cancelled";
        job.finishedAt = Date.now();
        job.statusMessage = "Job was cancelled.";
        this.inFlightSignatures.delete(job.promptSignature);
        return;
      }

      try {
        const waitResult = await this.callUpstream(
          "wait_job_finished",
          waitArgs,
          options,
        );

        const waitErr = mcpError(waitResult);
        if (waitErr) {
          job.status = "failed";
          job.error = waitErr;
          job.finishedAt = Date.now();
          job.statusMessage = `Job polling failed: ${waitErr}`;
          this.inFlightSignatures.delete(job.promptSignature);
          return;
        }

        const waitData = mcpData(waitResult);
        const status =
          waitData !== null && typeof waitData === "object"
            ? waitData as Record<string, unknown>
            : null;
        if (status?.failed === true || status?.status === "failed") {
          this.failJob(job, "Studio reported that the generation job failed.");
          job.resultPayload = waitData;
          return;
        }
        const isDone = status?.finished === true || status?.status === "completed";

        if (isDone) {
          job.status = "completed";
          job.resultPayload = waitData;
          job.finishedAt = Date.now();
          job.statusMessage = "Generation job completed.";
          this.inFlightSignatures.delete(job.promptSignature);
          return;
        }
        if (
          !status ||
          (status.finished !== false &&
            status.status !== "running" &&
            status.status !== "queued" &&
            status.status !== "pending")
        ) {
          this.failJob(
            job,
            "wait_job_finished returned no recognized running or completed status; refusing to report success.",
          );
          job.resultPayload = waitData;
          return;
        }

        // Wait before next check
        await new Promise((resolve) => setTimeout(resolve, 2000));
        attempt += 1;
      } catch (pollErr) {
        attempt += 1;
        if (attempt >= maxAttempts) {
          job.status = "failed";
          job.error = pollErr instanceof Error ? pollErr.message : String(pollErr);
          job.finishedAt = Date.now();
          this.inFlightSignatures.delete(job.promptSignature);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }

    job.status = "failed";
    job.error = "Generation job timed out.";
    job.finishedAt = Date.now();
    job.statusMessage = job.error;
    this.inFlightSignatures.delete(job.promptSignature);
  }

  private failJob(job: ManagedGenerationJob, message: string): void {
    job.status = "failed";
    job.error = message;
    job.finishedAt = Date.now();
    job.statusMessage = message;
    this.inFlightSignatures.delete(job.promptSignature);
  }
}

function schemaProperties(inputSchema: unknown): Record<string, unknown> {
  if (inputSchema === null || typeof inputSchema !== "object" || Array.isArray(inputSchema)) {
    return {};
  }
  const properties = (inputSchema as Record<string, unknown>).properties;
  return properties !== null && typeof properties === "object" && !Array.isArray(properties)
    ? properties as Record<string, unknown>
    : {};
}
