import { buildScenePlan } from "../shared/naming";
import type { StepKind, StepStatus } from "../shared/contracts";

type JobStatus = "draft" | "queued" | "running" | "paused" | "stopped" | "completed";

interface StoredJob {
  id: string;
  status: JobStatus;
  assetsReady: boolean;
}

export interface StoredStep {
  id: string;
  jobId: string;
  sceneIndex: number;
  stepIndex: number;
  sourceName: string;
  kind: StepKind;
  status: StepStatus;
  retryCount: number;
  resultKey?: string;
  error?: string;
}

export class InMemoryJobStore {
  private readonly jobs = new Map<string, StoredJob>();
  private readonly steps: StoredStep[] = [];
  private serial = 0;

  createDraft(sourceNames: string[]): StoredJob {
    const job: StoredJob = { id: `job-${++this.serial}`, status: "draft", assetsReady: false };
    this.jobs.set(job.id, job);
    sourceNames.forEach((sourceName, sceneIndex) => {
      buildScenePlan(sourceName, false).forEach((planned, stepIndex) => {
        this.steps.push({
          id: `${job.id}-${sceneIndex}-${stepIndex}`,
          jobId: job.id,
          sceneIndex,
          stepIndex,
          sourceName,
          kind: planned.kind,
          status: "pending",
          retryCount: 0,
        });
      });
    });
    return job;
  }

  markAssetsReady(jobId: string): void {
    this.job(jobId).assetsReady = true;
  }

  confirm(jobId: string): void {
    const job = this.job(jobId);
    if (!job.assetsReady) throw new Error("assets-not-ready");
    if (job.status !== "draft") throw new Error("job-already-confirmed");
    job.status = "queued";
  }

  claimNext(): StoredStep | null {
    const step = this.steps.find((candidate) => {
      const job = this.jobs.get(candidate.jobId);
      return candidate.status === "pending" && (job?.status === "queued" || job?.status === "running");
    });
    if (!step) return null;
    step.status = "claimed";
    this.job(step.jobId).status = "running";
    return { ...step };
  }

  complete(stepId: string, resultKey: string): StoredStep {
    const step = this.step(stepId);
    step.status = "succeeded";
    step.resultKey = resultKey;
    step.error = undefined;
    this.finishIfDone(step.jobId);
    return { ...step };
  }

  fail(stepId: string, error: string): StoredStep {
    const step = this.step(stepId);
    step.error = error;
    if (step.retryCount < 1) {
      step.retryCount += 1;
      step.status = "pending";
    } else {
      step.status = "failed";
      if (step.kind === "replace") {
        this.steps.filter((candidate) => candidate.jobId === step.jobId && candidate.sceneIndex === step.sceneIndex && candidate.status === "pending").forEach((candidate) => { candidate.status = "skipped"; candidate.error = "prerequisite-replace-failed"; });
      }
      this.finishIfDone(step.jobId);
    }
    return { ...step };
  }

  pause(jobId: string): void {
    this.job(jobId).status = "paused";
  }

  resume(jobId: string): void {
    const job = this.job(jobId);
    if (job.status !== "paused") throw new Error("job-not-paused");
    job.status = "queued";
  }

  stop(jobId: string): void {
    this.job(jobId).status = "stopped";
  }

  summary(jobId: string) {
    const steps = this.steps.filter((step) => step.jobId === jobId);
    return {
      id: jobId,
      status: this.job(jobId).status,
      total: steps.length,
      succeeded: steps.filter((step) => step.status === "succeeded").length,
      failed: steps.filter((step) => step.status === "failed").length,
      skipped: steps.filter((step) => step.status === "skipped").length,
    };
  }

  private finishIfDone(jobId: string): void {
    const remaining = this.steps.some(
      (step) => step.jobId === jobId && (step.status === "pending" || step.status === "claimed"),
    );
    if (!remaining) this.job(jobId).status = "completed";
  }

  private job(jobId: string): StoredJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error("job-not-found");
    return job;
  }

  private step(stepId: string): StoredStep {
    const step = this.steps.find((candidate) => candidate.id === stepId);
    if (!step) throw new Error("step-not-found");
    return step;
  }
}
