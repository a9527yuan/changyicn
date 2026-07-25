import { useEffect, useState } from "react";
import { PipelineApi } from "../lib/api";

export function AdminDashboard({ api }: { api: PipelineApi }) {
  const [data,setData]=useState<any>({tasks:[],bridgeOnline:false}),[error,setError]=useState("");
  const load=()=>api.listAdminTasks().then(setData).catch((e)=>setError(e.message));
  useEffect(()=>{load();const timer=setInterval(load,5000);return()=>clearInterval(timer)},[]);
  return <section className="management-page"><div className="management-stats"><article><span>全部任务</span><b>{data.tasks.length}</b></article><article><span>排队中</span><b>{data.tasks.filter((x:any)=>x.status==="queued").length}</b></article><article><span>异常任务</span><b>{data.tasks.filter((x:any)=>Number(x.failed_steps)>0).length}</b></article><article data-ok={data.bridgeOnline}><span>本地桥接</span><b>{data.bridgeOnline?"在线":"离线"}</b></article></div>{error&&<p className="management-error">{error}</p>}<div className="management-table"><table><thead><tr><th>任务</th><th>归属</th><th>类型</th><th>状态</th><th>进度</th><th>队列</th><th>操作</th></tr></thead><tbody>{data.tasks.map((x:any)=><tr key={x.id}><td><b>{x.id.slice(0,12)}</b><small>{new Date(x.created_at).toLocaleString()}</small></td><td>{x.display_name||x.owner_id}</td><td>{x.task_type==="sofa_pipeline"?"批量替换":"自由生图"}</td><td>{x.status}</td><td>{x.succeeded_steps||0}/{x.total_steps||0}</td><td>{x.queuePosition?`第 ${x.queuePosition} 位`:"—"}</td><td><button onClick={()=>api.expediteTask(x.id).then(load).catch(e=>setError(e.message))}>加急</button></td></tr>)}</tbody></table></div></section>
}
