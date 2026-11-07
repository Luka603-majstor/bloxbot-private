import { randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mcpData, mcpError } from "../../studioQueries";

export type GenerationJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface ManagedGenerationJob {
  id: string; // Job ID (either tool-assigned or BloxBot-tracked)
  studioId: string;
  toolName: string;
  parameters: Record<string, unknown>;
  promptSignature: string; // Used for deduplication
  status: GenerationJobStatus;
  startedAt: number;
  finishedAt: number | null;
  resultPayload: unknown | null;
  error: string | null;
  statusMessage?: string;
}

export class GenerationJobManager {
  private readonly jobs = new Map<string, ManagedGenerationJob>();
  private readonly inFlightSignatures = new Map<string, string>(); // promptSignature -> jobId

  constructor(
    private readonly callUpstream: (
      name: string,
      args: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) => Promise<CallToolResult>,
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
          {
            studio_id: job.studioId,
            job_id: serverJobId,
          },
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
        const isDone =
          waitData !== null && typeof waitData === "object"
            ? (waitData as Record<string, unknown>).finished === true ||
              (waitData as Record<string, unknown>).status === "completed"
            : true;

        if (isDone) {
          job.status = "completed";
          job.resultPayload = waitData;
          job.finishedAt = Date.now();
          job.statusMessage = "Generation job completed.";
          this.inFlightSignatures.delete(job.promptSignature);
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
    this.inFlightSignatures.delete(job.promptSignature);
  }
}
