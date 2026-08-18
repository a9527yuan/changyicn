import type { ReviewTemplateType } from "../../shared/buyer-review";

export type Permission = "batch" | "free" | "results" | "admin";

export type Session = {
  kind: "admin" | "staff" | "customer";
  permissions: readonly Permission[];
};

export type CanvasSSOTicket = {
  ticket: string;
  expiresAt: string;
};

export type NavPage = "upload" | "watermark" | "results" | "infinite-canvas";
export type UploadMode = "batch";
export type CreateMode = "batch" | "generate" | "prompt" | "reference";
export type TaskType = "sofa_pipeline" | "image_generation" | "image_reference_edit" | "watermark_removal";
export type TaskStatus = "draft" | "queued" | "running" | "paused" | "stopped" | "completed" | "failed";
export type TaskListFilters = { status?: TaskStatus | "all"; type?: TaskType | "all"; limit?: number };

export type ResultFilter = "all" | "image" | "sofa";
export type ResultOutputSummary = {
  id: string;
  position: number;
  outputName: string;
  status: TaskStep["status"];
  reviewStatus?: string;
  expiresAt: string | null;
  expired: boolean;
  downloadable: boolean;
};
export type ResultSummaryGroup = {
  id: string;
  taskType: TaskType;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
  status: TaskStatus;
  outputs: ResultOutputSummary[];
};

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
  averageSeconds: number | null;
  claimedOutputNames: string[];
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
  sceneId?: string;
  position?: number;
  sourceName?: string;
  watermarkOutcome?: "removed" | "not_found" | null;
  expiresAt?: string | null;
  expired?: boolean;
  downloadable?: boolean;
};

export type SceneReview = {
  sceneId: string;
  position: number;
  sourceName: string;
  groupName: string;
  templateType: ReviewTemplateType;
  finalText: string;
  source: "template" | "ai" | "manual";
  automaticText: string;
  automaticSource: "local" | "ai";
  promptSnapshot: string;
  manualText: string;
  updatedAt: string;
};

export type TaskDetail = {
  id: string;
  displayName: string;
  taskType: TaskType;
  status: TaskStatus;
  steps: TaskStep[];
  sceneReviews?: SceneReview[];
};
export type HashedSceneInput = { name: string; hash: string };
type CreateBatchJobBase = {
  keepReplacement: true;
  submitKey: string;
  displayName: string;
  model: string;
  reviewTemplateType?: ReviewTemplateType;
  customInstructions?: string;
  supportReferences: string[];
  conflictStrategy: "resume";
};
export type CreateBatchJobInput = CreateBatchJobBase & (
  | { productHash: string; scenes: HashedSceneInput[] }
  | { productHash?: never; scenes: string[] }
);

export type DuplicateBatchScene = {
  hash: string;
  sourceName: string;
  jobId: string;
  sceneId: string;
  jobStatus: string;
};

export type NewBatchScene = {
  id: string;
  position: number;
  sourceName: string;
  hash: string;
};

type HashedBatchJobBase = {
  duplicateScenes: DuplicateBatchScene[];
  references: Array<{ id: string; position: number; originalName: string }>;
};

export type CreatedBatchJob = (HashedBatchJobBase & (
  | { id: string; status: "draft"; sceneCount: number; newScenes: NewBatchScene[] }
  | { id: null; status: "duplicate"; sceneCount: 0; newScenes: [] }
)) | {
  id: string;
  status: "draft";
  sceneCount: number;
  scenes: Array<{ id: string; position: number; sourceName: string }>;
  references: Array<{ id: string; position: number; originalName: string }>;
};

export type ImageRatio = "auto" | "square" | "landscape" | "portrait" | "wide" | "source";
export type ImageContextMessage = { role: "user" | "assistant"; content: string };
export type ImageOutputStatus = "pending" | "claimed" | "succeeded" | "failed";

export type CreateImageJobInput = {
  prompt: string;
  model: string;
  ratio: ImageRatio;
  count: number;
  references: string[];
  messages?: ImageContextMessage[];
};

export type CreatedImageJob = {
  id: string;
  status: "draft";
  taskType: "image_generation" | "image_reference_edit";
  references: Array<{ id: string; sourceName: string; position: number }>;
  outputs: Array<{ id: string; position: number; outputName: string; status: "pending" }>;
  expiresAt: string;
};

export type ImageJobOutput = {
  id: string;
  position: number;
  outputName: string;
  status: ImageOutputStatus;
  error: string | null;
  resultAvailable: boolean;
  expiresAt: string | null;
  expired: boolean;
};

export type ImageJobStatus = {
  id: string;
  status: TaskStatus;
  taskType: "image_generation" | "image_reference_edit";
  outputs: ImageJobOutput[];
};
export type WatermarkSourceInput = {
  name: string;
  type: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
};
export type CreateWatermarkJobInput = { displayName: string; sources: WatermarkSourceInput[] };
export type CreatedWatermarkJob = {
  id: string;
  status: "draft";
  taskType: "watermark_removal";
  sources: Array<{ id: string; position: number; sourceName: string; outputName: string }>;
  expiresAt: string;
};

