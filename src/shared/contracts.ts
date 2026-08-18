import type { ReviewTemplateType } from "./buyer-review";

export type LegacyStepKind = "left45" | "right45";
export type NewStepKind = "replace" | "front" | "side" | "close" | "wide";
export type StepKind = NewStepKind | LegacyStepKind;

export type StepStatus = "pending" | "claimed" | "succeeded" | "failed" | "skipped";

export type ImageRatio = "auto" | "square" | "landscape" | "portrait" | "wide" | "source";
export type ImageMode = "generation" | "reference_edit";

export interface ImageDraft {
  prompt: string;
  references: File[];
  ratio: ImageRatio;
  count: number;
  model: string;
}

export type ImageDraftValidation = { ok: true } | { ok: false; message: string };

export interface ImageJobInput {
  prompt: string;
  model: string;
  ratio: ImageRatio;
  count: number;
  references: string[];
  messages?: Array<{ role: "user" | "assistant"; content: string }>;
}

export interface ImageJobOutput {
  id: string;
  position: number;
  outputName: string;
  status: StepStatus;
}

export type TaskKind = "sofa_pipeline" | "image_generation" | "image_reference_edit" | "watermark_removal";

export interface PlannedStep {
  kind: NewStepKind;
  angleNumber: "00" | "01" | "02" | "03" | "04";
  angleName: "替换基础图" | "正面" | "侧面" | "近景" | "远景";
  outputName: string;
  formalOutputName?: string;
}

export interface SceneManifest {
  sourceName: string;
  groupName: string;
  selected: boolean;
  damaged: boolean;
  duplicateOf?: string;
  steps: PlannedStep[];
}

export interface JobSummary {
  id: string;
  status: "draft" | "queued" | "running" | "paused" | "stopped" | "completed";
  sceneCount: number;
  replacementCalls: number;
  angleCalls: number;
  totalCalls: number;
}

export interface ImageJobReference {
  id: string;
  sourceName: string;
  position: number;
}

export type WatermarkRemovalClaim = {
  id: string;
  jobId: string;
  claimToken: string;
  leaseUntil: string;
  taskType: "watermark_removal";
  logoAssetKey: string;
  sourceAssetKey: string;
  sourceName: string;
  sourceType: "image/jpeg" | "image/png" | "image/webp";
  sourceWidth: number;
  sourceHeight: number;
  outputName: string;
};
export type BridgeClaim =
  | ({ taskType: "sofa_pipeline" } & Record<string, unknown>)
  | { id: string; jobId: string; taskType: "image_generation"; prompt: string; model: string; ratio: ImageRatio; outputPosition: number; outputName: string }
  | { id: string; jobId: string; taskType: "image_reference_edit"; prompt: string; model: string; ratio: ImageRatio; outputPosition: number; outputName: string; referenceAssetKeys: string[] }
  | WatermarkRemovalClaim;





export interface CreateBatchJobInput {
  scenes: string[];
  keepReplacement: true;
  submitKey: string;
  displayName: string;
  model: string;
  reviewTemplateType: ReviewTemplateType;
  customInstructions?: string;
  supportReferences: string[];
  conflictStrategy: "resume";
}


