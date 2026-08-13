import { useEffect, useMemo, useRef, useState } from "react";
import { BATCH_OUTPUT_COUNT, naturalCompare } from "../../shared/naming";
import { PipelineApi, type CloudJob, type ResultGroup } from "../lib/api";
import { buildPreflight, isSupportedImage } from "../lib/preflight";
import { startJobPolling } from "../lib/job-polling";
import { ResultGallery, type SofaResultGroup } from "./ResultGallery";
import { SceneQueue } from "./SceneQueue";

type LocalImage = { id: string; sourcePath: string; file: File; url: string; selected: boolean };
export type PipelineApiClient = { createJob(names: string[], keep: boolean): Promise<CloudJob>; upload(jobId: string, scope: "main" | "scene", id: string, file: Blob): Promise<void>; confirm(jobId: string): Promise<void>; controlJob?(jobId:string,action:"pause"|"resume"|"stop"):Promise<unknown>; status?(jobId: string): Promise<unknown>; listResults?(type: "all" | "image" | "sofa"): Promise<ResultGroup[]>; fetchResult?(jobId: string, stepId: string): Promise<Blob> };
export type PipelineApiFactory = (accessCode: string) => PipelineApiClient;
type Props = { apiFactory?: PipelineApiFactory; resultGroups?: SofaResultGroup[]; resultsLoading?: boolean; initialCode?: string };
const STEPS = ["上传主产品", "导入场景图", "规则预检", "批量生成", "结果归档"] as const;
const DEFAULT_API_FACTORY: PipelineApiFactory = (code) => new PipelineApi(code);

export function SofaStudio({ apiFactory = DEFAULT_API_FACTORY, resultGroups, resultsLoading, initialCode = "" }: Props) {
  const accessCode = initialCode;
  const productInput = useRef<HTMLInputElement>(null), sceneInput = useRef<HTMLInputElement>(null);
  const productUrl = useRef<string | null>(null), sceneUrls = useRef<string[]>([]), resultUrls = useRef(new Map<string, string>()), pollGeneration = useRef(0);
  const jobStatusRef = useRef("");
  const [product, setProduct] = useState<LocalImage | null>(null), [scenes, setScenes] = useState<LocalImage[]>([]);
  const [scanned, setScanned] = useState(false), [keepReplacement, setKeepReplacement] = useState(false);
  const [status, setStatus] = useState("等待配置"), [uploading, setUploading] = useState(false), [uploadProgress,setUploadProgress]=useState(0), [jobId, setJobId] = useState(() => localStorage.getItem("changyi-active-batch-job") ?? ""), [jobStatus,setJobStatus]=useState(""), [restoringJob,setRestoringJob]=useState(() => !localStorage.getItem("changyi-active-batch-job"));
  const [ownedGroups, setOwnedGroups] = useState<SofaResultGroup[]>([]), [ownedLoading, setOwnedLoading] = useState(false);
  const selected = useMemo(() => scenes.filter((scene) => scene.selected), [scenes]);
  const duplicateBasenames = useMemo(() => { const seen = new Set<string>(), duplicates = new Set<string>(); selected.forEach(({ file }) => { const name = file.name.toLocaleLowerCase(); if (seen.has(name)) duplicates.add(file.name); else seen.add(name); }); return [...duplicates]; }, [selected]);
  const preview = useMemo(() => buildPreflight(selected.map((scene) => scene.file.name)), [selected]);
  const hasBlockingJob = restoringJob || (!!jobId && !["completed", "stopped"].includes(jobStatus));
  useEffect(() => () => { if (productUrl.current) URL.revokeObjectURL(productUrl.current); sceneUrls.current.forEach((url) => URL.revokeObjectURL(url)); resultUrls.current.forEach((url) => URL.revokeObjectURL(url)); }, []);
  useEffect(() => {
    if (jobId || resultGroups !== undefined || !accessCode) { setRestoringJob(false); return; }
    const api = apiFactory(accessCode);
    if (!api.listResults) { setRestoringJob(false); return; }
    let active = true;
    setRestoringJob(true);
    api.listResults("sofa").then((groups) => {
      if (!active) return;
      const current = [...groups]
        .filter((group) => ["queued", "running", "paused"].includes(group.status))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      if (!current) return;
      localStorage.setItem("changyi-active-batch-job", current.id);
      jobStatusRef.current = current.status;
      setJobStatus(current.status);
      setJobId(current.id);
      setStatus("已恢复正在处理的任务");
    }).catch((error) => {
      if (active) setStatus(error instanceof Error ? error.message : "读取未完成任务失败");
    }).finally(() => {
      if (active) setRestoringJob(false);
    });
    return () => { active = false; };
  }, [jobId, accessCode, apiFactory, resultGroups]);
  useEffect(() => {
    const generation = ++pollGeneration.current; let disposed = false, visibleSignature = "[]", loadingVisible = true;
    const active = () => !disposed && pollGeneration.current === generation;
    resultUrls.current.forEach((url) => URL.revokeObjectURL(url)); resultUrls.current.clear(); setOwnedGroups([]);
    if (!jobId || resultGroups !== undefined) return;
    const api = apiFactory(accessCode); if (!api.status) return; setOwnedLoading(true);
    const labels = { replace: "替换基础图", front: "正面", left45: "左前45°", right45: "右前45°", wide: "远景" } as const;
    const stopPolling = startJobPolling({ document, request: async () => {
      const raw = await api.status!(jobId) as { job?: { status?: string }; steps?: Array<{ id:string; kind:keyof typeof labels; status:"pending"|"claimed"|"succeeded"|"failed"|"skipped"; source_name?:string; group_name?:string }> };
      const groups = new Map<string, SofaResultGroup>(), signatureSteps: unknown[] = []; let expired = "";
      for (const step of raw.steps ?? []) {
        const sceneName = step.source_name ?? step.group_name ?? "未命名场景"; if (!groups.has(sceneName)) groups.set(sceneName,{sceneName,steps:[]});
        let downloadUrl = resultUrls.current.get(step.id), stepStatus = step.status;
        if (step.status === "succeeded" && !downloadUrl && api.fetchResult) { try { const blob=await api.fetchResult(jobId,step.id); if (!active()) continue; downloadUrl=URL.createObjectURL(blob); resultUrls.current.set(step.id,downloadUrl); } catch(error) { stepStatus="failed"; expired=error instanceof Error?error.message:"读取结果失败"; } }
        groups.get(sceneName)!.steps.push({id:step.id,kind:step.kind,label:labels[step.kind],status:stepStatus,downloadUrl,previewUrl:downloadUrl});
        signatureSteps.push([sceneName,step.kind,labels[step.kind],stepStatus,downloadUrl ?? ""]);
      }
      return {status: raw.job?.status ?? "running", groups:[...groups.values()], expired, signature:JSON.stringify(signatureSteps)};
    }, onStatus: (value) => { if (!active()) return; const item=value as {status:string;groups:SofaResultGroup[];expired?:string;signature:string};if(jobStatusRef.current!==item.status){jobStatusRef.current=item.status;setJobStatus(item.status)}if(item.signature!==visibleSignature){visibleSignature=item.signature;setOwnedGroups(item.groups);}if(loadingVisible){loadingVisible=false;setOwnedLoading(false);}if(item.expired)setStatus(item.expired);else if(item.status==="completed"){setStatus("任务已完成");localStorage.removeItem("changyi-active-batch-job");} }, onError: (error) => {if (!active()) return;if(loadingVisible){loadingVisible=false;setOwnedLoading(false);}setStatus(error instanceof Error?error.message:"读取任务状态失败");} });
    return () => { disposed = true; stopPolling(); };
  }, [jobId, accessCode, apiFactory, resultGroups]);
  const scan = () => { if (duplicateBasenames.length) { setScanned(false); setStatus(`存在同名场景文件：${duplicateBasenames.join("、")}，请取消重复项后再扫描`); return; } const ready = Boolean(product && selected.length); setScanned(ready); setStatus(ready ? "清单已生成，请核对后确认执行" : "还不能执行"); };
  const confirm = async () => {
    if (hasBlockingJob) { setStatus("已有任务正在处理，请勿重复提交"); return; }
    if (!product || !selected.length || !accessCode) { setStatus("请输入网站访问口令后再执行"); return; }
    setUploading(true); setStatus("正在建立网站任务……");
    try { const api = apiFactory(accessCode); const job = await api.createJob(selected.map((scene) => scene.file.name), keepReplacement); setUploadProgress(5); await api.upload(job.id, "main", "product", product.file); setUploadProgress(15); for (const [i, scene] of selected.entries()) { setStatus(`正在上传场景 ${i + 1} / ${selected.length}：${scene.file.name}`); await api.upload(job.id, "scene", job.scenes[i].id, scene.file); setUploadProgress(15+Math.round((i+1)/selected.length*80)); } await api.confirm(job.id); setUploadProgress(100); setJobId(job.id);localStorage.setItem("changyi-active-batch-job",job.id);jobStatusRef.current="queued";setJobStatus("queued"); setStatus("任务已提交，本地桥接将开始处理"); } catch (error) { setStatus(error instanceof Error ? error.message : "任务提交失败"); } finally { setUploading(false); }
  };
  const control=async(action:"pause"|"resume"|"stop")=>{const api=apiFactory(accessCode);if(!api.controlJob)return;try{await api.controlJob(jobId,action);setJobStatus(action==="pause"?"paused":action==="resume"?"queued":"stopped");setStatus(action==="pause"?"当前图片完成后暂停":action==="resume"?"已重新进入队列，只生成剩余内容":"任务已停止");if(action==="stop")localStorage.removeItem("changyi-active-batch-job")}catch(e){setStatus((e as Error).message)}};
  const chooseProduct = (file?: File) => { if (!file) return; if (productUrl.current) URL.revokeObjectURL(productUrl.current); const url = URL.createObjectURL(file); productUrl.current = url; setProduct({ id: file.name, sourcePath: file.name, file, url, selected: true }); setScanned(false); };
  const chooseScenes = (files: File[]) => { sceneUrls.current.forEach((url) => URL.revokeObjectURL(url)); const next = files.filter((file) => isSupportedImage(file.name)).sort((a, b) => naturalCompare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name)).map((file, index) => { const sourcePath = file.webkitRelativePath || file.name; return { id: file.webkitRelativePath || `${file.name}#${index}`, sourcePath, file, url: URL.createObjectURL(file), selected: true }; }); sceneUrls.current = next.map((scene) => scene.url); setScenes(next); setScanned(false); };
  return <section className="sofa-studio">
    <header className="studio-heading"><p className="kicker">一张主产品 · 一批场景 · 每组五步</p><h1>沙发场景批量工坊</h1><p>图片先在本地形成清单，确认后才会建立云端任务。</p></header>
    <div className="studio-rail-wrap"><h2>五步处理轨道</h2><ol className="process-rail" aria-label="五步处理轨道">{STEPS.map((step, i) => <li key={step} data-status="pending"><b>{String(i).padStart(2, "0")}</b><span>{step}</span><small>待处理</small></li>)}</ol></div>
    <div className="sofa-operations">
      <section className="operation-region product-region" aria-label="锁定主产品"><header><span>01</span><h2>锁定主产品</h2></header><button type="button" className="drop-card product" onClick={() => productInput.current?.click()}>{product ? <><img src={product.url} alt="主产品预览" /><span>{product.file.name}</span></> : <><strong>＋</strong><span>选择主沙发图片</span><small>PNG / JPG / JPEG / WEBP</small></>}</button><input ref={productInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => { chooseProduct(e.target.files?.[0]); e.currentTarget.value = ""; }} />{product && <button type="button" className="text-button" onClick={() => { if (productUrl.current) URL.revokeObjectURL(productUrl.current); productUrl.current = null; if (productInput.current) productInput.current.value = ""; setProduct(null); setScanned(false); }}>清除选择</button>}<label className="field-label">场景图片文件夹</label><button type="button" className="select-row" onClick={() => sceneInput.current?.click()}><span>{scenes.length ? `已读取 ${scenes.length} 张图片` : "选择场景文件夹"}</span><b>浏览</b></button><input ref={sceneInput} hidden type="file" multiple accept="image/png,image/jpeg,image/webp" {...({ webkitdirectory: "" } as object)} onChange={(e) => { chooseScenes(Array.from(e.target.files ?? [])); e.currentTarget.value = ""; }} /><p className="privacy-note">选择与扫描只发生在本机，不会调用生图接口。</p><section className="strict-rules" aria-label="严格替换规则"><h3>严格替换规则</h3><ul><li>主产品绝对保持</li><li>只替换原场景沙发</li><li>按上传顺序单张输出</li></ul></section></section>
      <section className="operation-region scenes-region" aria-label="场景队列"><header><span>02</span><h2>场景队列</h2><div className="counts"><b>{selected.length}</b> 场景 · <b>{preview.totalCalls}</b> 调用</div></header>{!scenes.length ? <div className="empty"><span>□</span><h3>场景清单仍为空</h3><p>选择文件夹后，将按文件名自然顺序显示。</p></div> : <><SceneQueue scenes={scenes.map((scene) => scene.file)} locked={uploading || hasBlockingJob} onChange={(files) => { const next = files.map((file) => scenes.find((scene) => scene.file === file)).filter((scene): scene is LocalImage => !!scene); setScenes(next); setScanned(false); }} /><div className="list-tools"><button type="button" onClick={() => { setScenes(scenes.map((s) => ({ ...s, selected: true }))); setScanned(false); }}>全选</button><button type="button" onClick={() => { setScenes(scenes.map((s) => ({ ...s, selected: false }))); setScanned(false); }}>取消全选</button><span>按文件名自然顺序</span></div><div className="scene-list">{scenes.map((scene, i) => <article key={scene.id} className={!scene.selected ? "muted" : ""}><input aria-label={`选择 ${scene.file.name}`} type="checkbox" checked={scene.selected} onChange={() => { setScenes(scenes.map((item, n) => n === i ? { ...item, selected: !item.selected } : item)); setScanned(false); }} /><img src={scene.url} alt="" loading="lazy" decoding="async" /><div><b>{scene.file.name}</b><small>{scene.sourcePath}</small><small>{(scene.file.size / 1048576).toFixed(2)} MB</small></div><span>待处理</span></article>)}</div></>}</section>
      <section className="operation-region task-region" aria-label="任务与结果"><header><span>03</span><h2>任务与结果</h2></header><label className="check"><input type="checkbox" checked={keepReplacement} onChange={(e) => setKeepReplacement(e.target.checked)} /> 每组保留替换基础图（共 {BATCH_OUTPUT_COUNT} 张）</label><button type="button" className="scan-button" onClick={scan}>扫描并预览</button>{uploading&&<progress max="100" value={uploadProgress} aria-label="上传总进度"/>}<section className="confirmation batch-action-bar" aria-label="批量生成操作栏"><div role="status" aria-live="polite" aria-atomic="true"><span className="status-dot" /><b>{status}</b>{scanned && <small>替换 {preview.replacementCalls} 次 · 多角度 {preview.angleCalls} 次 · 合计 {preview.totalCalls} 次</small>}</div><button type="button" onClick={confirm} disabled={!scanned || !product || !selected.length || duplicateBasenames.length > 0 || uploading || hasBlockingJob}>{uploading ? `正在上传 ${uploadProgress}%` : "确认执行并上传"}</button></section>{jobId && <div className="job-banner"><b>网站任务已建立</b><span>{jobId}</span><div>{(["queued","running"].includes(jobStatus))&&<button onClick={()=>control("pause")}>暂停</button>}{jobStatus==="paused"&&<button onClick={()=>control("resume")}>继续</button>}{["queued","running","paused"].includes(jobStatus)&&<button onClick={()=>control("stop")}>停止</button>}</div></div>}<ResultGallery groups={resultGroups ?? ownedGroups} keepReplacement={keepReplacement} loading={resultsLoading ?? ownedLoading} /></section>
    </div>
  </section>;
}



