export type CloudJob = {
  id: string;
  status: string;
  sceneCount: number;
  scenes: Array<{ id: string; sourceName: string }>;
};

export type ImageCloudJob = {
  id: string;
  status: string;
  taskType: string;
  references: Array<{ id: string; sourceName: string; position: number }>;
  outputs: Array<{ id: string; position: number; outputName: string; status: string }>;
  expiresAt?: string;
};

export type ResultOutput = { id: string; position: number; outputName: string; status: string; downloadable: boolean };
export type ResultGroup = { id: string; taskType: "sofa_pipeline" | "image_generation" | "image_reference_edit"; createdAt: string; expiresAt: string; expired: boolean; status: string; outputs: ResultOutput[] };

export class PipelineApi {
  constructor(private readonly ownerKey: string, private readonly base = "", private readonly credentialKind: "admin" | "staff" | "customer" = "admin", private readonly deviceId = "") {}

  private headers(extra?: HeadersInit): HeadersInit {
    if (this.credentialKind === "customer") return { "X-Access-Code": this.ownerKey, "X-Device-Id": this.deviceId, ...extra };
    if (this.credentialKind === "staff") return { "X-Staff-Code": this.ownerKey, "X-Device-Id": this.deviceId, ...extra };
    return { Authorization: `Bearer ${this.ownerKey}`, ...extra };
  }

  async session(): Promise<Record<string, unknown>> { const response=await fetch(`${this.base}/api/session`,{headers:this.headers()}); if(!response.ok)throw new Error(response.status===409?"访问码已在另一台设备使用":response.status===401?"访问凭证错误或已过期":`登录失败（${response.status}）`); return response.json(); }
  async listStaff(): Promise<any[]> { const response=await fetch(`${this.base}/api/admin/staff`,{headers:this.headers()}); if(!response.ok)throw new Error(`读取员工失败（${response.status}）`); return ((await response.json()) as any).staff??[]; }
  async createStaff(displayName:string): Promise<any> { const response=await fetch(`${this.base}/api/admin/staff`,{method:"POST",headers:this.headers({"Content-Type":"application/json"}),body:JSON.stringify({displayName})}); if(!response.ok)throw new Error(`创建员工失败（${response.status}）`); return response.json(); }
  async staffAction(id:string,action:"reset-code"|"unbind-device"|"disable"): Promise<any> { const response=await fetch(`${this.base}/api/admin/staff/${id}/${action}`,{method:"POST",headers:this.headers()}); if(!response.ok)throw new Error(`员工操作失败（${response.status}）`); return response.json(); }  async listAdminTasks(): Promise<any> { const response=await fetch(`${this.base}/api/admin/tasks`,{headers:this.headers()}); if(!response.ok)throw new Error(`读取任务总览失败（${response.status}）`); return response.json(); }
  async expediteTask(id:string): Promise<void> { const response=await fetch(`${this.base}/api/admin/tasks/${id}/expedite`,{method:"POST",headers:this.headers()}); if(!response.ok)throw new Error(`任务加急失败（${response.status}）`); }
  async listAccessCodes(): Promise<any[]> { const response=await fetch(`${this.base}/api/admin/access-codes`,{headers:this.headers()}); if(!response.ok)throw new Error(`读取访问码失败（${response.status}）`); return ((await response.json()) as any).accessCodes??[]; }
  async createAccessCode(displayName:string,quota:number): Promise<any> { const response=await fetch(`${this.base}/api/admin/access-codes`,{method:"POST",headers:this.headers({"Content-Type":"application/json"}),body:JSON.stringify({displayName,quota})}); if(!response.ok)throw new Error(`创建访问码失败（${response.status}）`); return response.json(); }
  async accessCodeAction(id:string,action:"disable"|"reactivate"|"reset-code"|"unbind-device"): Promise<any> { const response=await fetch(`${this.base}/api/admin/access-codes/${id}/${action}`,{method:"POST",headers:this.headers()}); if(!response.ok)throw new Error(`访问码操作失败（${response.status}）`); return response.json(); }
  async controlJob(id:string,action:"pause"|"resume"|"stop"):Promise<any>{const response=await fetch(`${this.base}/api/jobs/${id}/${action}`,{method:"POST",headers:this.headers()});if(!response.ok)throw new Error(`任务操作失败（${response.status}）`);return response.json();}

  async createJob(sceneNames: string[], keepReplacement: boolean): Promise<CloudJob> {
    const response = await fetch(`${this.base}/api/jobs`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ scenes: sceneNames, keepReplacement, conflictStrategy: "resume" }),
    });
    if (!response.ok) throw new Error(`创建任务失败（${response.status}）`);
    return response.json();
  }

  async loadImageModels(): Promise<string[]> {
    const response = await fetch(`${this.base}/api/image-models`, { headers: this.headers() });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`读取模型失败（${response.status}）`);
    const body = await response.json() as { models?: Array<string | { id: string }> } | string[];
    const values = Array.isArray(body) ? body : body.models ?? [];
    return values.map((value) => typeof value === "string" ? value : value.id).filter(Boolean);
  }

  async bridgeStatus(): Promise<{ online: boolean; models: string[] }> {
    const response = await fetch(`${this.base}/api/bridge/status`, { headers: this.headers() });
    if (!response.ok) throw new Error(`读取桥接状态失败（${response.status}）`);
    return response.json();
  }

  async listResults(type: "all" | "image" | "sofa"): Promise<ResultGroup[]> {
    const response = await fetch(`${this.base}/api/results?type=${type}&limit=60`, { headers: this.headers() });
    if (!response.ok) throw new Error(`读取结果库失败（${response.status}）`);
    const body = await response.json() as { groups?: ResultGroup[] };
    if (!Array.isArray(body.groups)) throw new Error("结果库响应格式无效");
    return body.groups;
  }

  async fetchResult(jobId: string, stepId: string): Promise<Blob> {
    const response = await fetch(`${this.base}/api/jobs/${jobId}/results/${stepId}`, { headers: this.headers() });
    if (response.status === 404) throw new Error("结果已过期");
    if (!response.ok) throw new Error(`读取结果失败（${response.status}）`);
    return response.blob();
  }

  async createImageJob(input: { prompt: string; model: string; ratio: string; count: number; references: string[]; messages?: Array<{ role: "user" | "assistant"; text: string }> }): Promise<ImageCloudJob> {
    const response = await fetch(`${this.base}/api/image-jobs`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ ...input, messages: input.messages?.map(({ role, text }) => ({ role, content: text })) }),
    });
    if (!response.ok) throw new Error(`创建生图任务失败（${response.status}）`);
    const body = await response.json() as unknown;
    if (!body || typeof body !== "object" || typeof (body as ImageCloudJob).id !== "string" || !Array.isArray((body as ImageCloudJob).references) || !Array.isArray((body as ImageCloudJob).outputs)) {
      throw new Error("生图任务响应格式无效");
    }
    return body as ImageCloudJob;
  }

  async retryImageOutput(jobId: string, stepId: string): Promise<{ id: string; status: string }> {
    const response = await fetch(`${this.base}/api/image-jobs/${jobId}/steps/${stepId}/retry`, { method: "POST", headers: this.headers() });
    if (!response.ok) throw new Error(`重试输出失败（${response.status}）`);
    return response.json();
  }

  async uploadImageReference(jobId: string, referenceId: string, file: Blob): Promise<void> {
    const response = await fetch(`${this.base}/api/image-jobs/${jobId}/references/${referenceId}`, {
      method: "PUT",
      headers: this.headers({ "Content-Type": file.type || "application/octet-stream" }),
      body: file,
    });
    if (!response.ok) throw new Error(`上传参考图失败（${response.status}）`);
  }

  async confirmImageJob(jobId: string): Promise<{ id: string; status: string }> {
    const response = await fetch(`${this.base}/api/image-jobs/${jobId}/confirm`, {
      method: "POST",
      headers: this.headers(),
    });
    if (!response.ok) throw new Error(`确认生图任务失败（${response.status}）`);
    return response.json();
  }

  async upload(jobId: string, scope: "main" | "scene", id: string, file: Blob): Promise<void> {
    const response = await fetch(`${this.base}/api/jobs/${jobId}/assets/${scope}/${id}`, {
      method: "PUT",
      headers: this.headers({ "Content-Type": file.type || "application/octet-stream" }),
      body: file,
    });
    if (!response.ok) throw new Error(`上传图片失败（${response.status}）`);
  }

  async confirm(jobId: string): Promise<void> {
    const response = await fetch(`${this.base}/api/jobs/${jobId}/confirm`, { method: "POST", headers: this.headers() });
    if (!response.ok) throw new Error(`确认任务失败（${response.status}）`);
  }

  async status(jobId: string) {
    const response = await fetch(`${this.base}/api/jobs/${jobId}`, { headers: this.headers() });
    if (!response.ok) throw new Error(`读取任务失败（${response.status}）`);
    return response.json();
  }

  resultUrl(jobId: string, stepId: string): string {
    return `${this.base}/api/jobs/${jobId}/results/${stepId}`;
  }
}



