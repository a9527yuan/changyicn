export type Permission = "batch" | "free" | "results" | "admin";

export type Session = {
  kind: "admin" | "staff" | "customer";
  permissions: readonly Permission[];
};

export type NavPage = "home" | "create" | "tasks" | "results" | "settings";
export type CreateMode = "sofa" | "image" | "reference";
export type TaskType = "sofa_pipeline" | "image_generation" | "image_reference_edit";
export type TaskStatus = "draft" | "queued" | "running" | "paused" | "stopped" | "completed" | "failed";
export type TaskListFilters = { status?: TaskStatus | "all"; type?: TaskType | "all"; limit?: number };

export type TaskSummary = {
  id: string;
  displayName: string;
  taskType: TaskType;
  status: TaskStatus;
  total: number;
  succeeded: number;
  failed: number;
  pending: number;
  claimed: number;
  queuePosition: number | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
};

export type TaskStep = {
  id: string;
  outputName: string;
  kind: string;
  status: "pending" | "claimed" | "succeeded" | "failed" | "skipped";
  error: string | null;
};

export type TaskDetail = {
  id: string;
  displayName: string;
  taskType: TaskType;
  status: TaskStatus;
  steps: TaskStep[];
};
