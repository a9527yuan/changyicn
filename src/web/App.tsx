import { useEffect, useMemo, useState } from "react";
import { PipelineApi } from "./lib/api";
import { startJobPolling } from "./lib/job-polling";
import { AppShell, type BridgeState, type Workspace } from "./components/AppShell";
import { SofaStudio } from "./components/SofaStudio";
import { ImageStudio } from "./components/ImageStudio";
import { ResultsLibrary } from "./components/ResultsLibrary";
import { AdminDashboard } from "./components/AdminDashboard";
import { AccessCodeManager } from "./components/AccessCodeManager";

type Session={kind:"admin"|"staff"|"customer";permissions:string[];quotaRemaining?:number;expiresAt?:string};
const deviceId=()=>{let id=localStorage.getItem("changyi-device-id");if(!id){id=crypto.randomUUID();localStorage.setItem("changyi-device-id",id)}return id};

export default function App(_props: { apiFactory?: (accessCode:string)=>unknown; initialSession?: Session | null } = {}){
 const [workspace,setWorkspace]=useState<Workspace>("sofa"),[kind,setKind]=useState<"admin"|"staff"|"customer">("admin"),[secret,setSecret]=useState(""),[session,setSession]=useState<Session|null>(_props.initialSession??null),[error,setError]=useState(""),[bridgeState,setBridgeState]=useState<BridgeState>("waiting");
 const api=useMemo(()=>new PipelineApi(secret,"",kind,kind!=="admin"?deviceId():""),[secret,kind]);
 const login=async()=>{setError("");try{const next=await api.session() as unknown as Session;setSession(next);setWorkspace(next.permissions.includes("batch") ? "sofa" : "image")}catch(e){setError((e as Error).message)}};
 useEffect(()=>{if(!session||session.kind!=="admin"){setBridgeState("waiting");return}return startJobPolling({document,intervalMs:10000,request:async()=>({status:(await api.bridgeStatus()).online?"online":"offline"}),onStatus:x=>setBridgeState(x.status==="online"?"online":"offline"),onError:()=>setBridgeState("offline")})},[session,api]);
 if(!session)return <main className="login-page"><section><h1>进入图像工作台</h1><p>管理员使用通用码；内部员工使用个人固定码；临时用户使用管理员提供的访问码。</p><div className="login-tabs"><button aria-pressed={kind==="admin"} onClick={()=>setKind("admin")}>管理员</button><button aria-pressed={kind==="staff"} onClick={()=>setKind("staff")}>内部员工</button><button aria-pressed={kind==="customer"} onClick={()=>setKind("customer")}>临时用户</button></div><label>{kind==="admin"?"管理员通用码":kind==="staff"?"员工固定码":"临时访问码"}<input type="password" value={secret} onChange={e=>setSecret(e.target.value)} onKeyDown={e=>e.key==="Enter"&&login()}/></label>{error&&<p className="login-error">{error}</p>}<button className="login-submit" disabled={!secret.trim()} onClick={login}>进入工作台</button>{kind==="customer"&&<small>首次使用后24小时有效，仅允许当前设备使用。</small>}</section></main>;
 const factory=()=>api,isAdmin=session.kind==="admin";
 return <AppShell workspace={workspace} onWorkspaceChange={setWorkspace} bridgeState={bridgeState} isAdmin={isAdmin} onAccessCodeChange={()=>undefined}>
   {workspace==="sofa"&&session.permissions.includes("batch")&&<SofaStudio apiFactory={factory} initialCode={secret}/>} 
   {workspace==="image"&&<ImageStudio apiFactory={factory} initialCode={secret}/>} 
   {workspace==="results"&&<ResultsLibrary accessCode={secret} apiFactory={factory}/>} 
   {workspace==="admin"&&isAdmin&&<AdminDashboard api={api}/>} 
   {workspace==="codes"&&isAdmin&&<AccessCodeManager api={api}/>} 
 </AppShell>
}
