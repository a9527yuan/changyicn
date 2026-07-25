import { useEffect, useState } from "react";
import { PipelineApi } from "../lib/api";

type OneTimeCode = { id: string; name: string; kind: "staff" | "customer"; code: string };

export function AccessCodeManager({ api }: { api: PipelineApi }) {
  const [customers, setCustomers] = useState<any[]>([]);
  const [staff, setStaff] = useState<any[]>([]);
  const [customerName, setCustomerName] = useState("");
  const [staffName, setStaffName] = useState("");
  const [quota, setQuota] = useState(20);
  const [created, setCreated] = useState<OneTimeCode[]>([]);
  const [error, setError] = useState("");
  const load = async () => {
    const [nextCustomers, nextStaff] = await Promise.all([api.listAccessCodes(), api.listStaff()]);
    setCustomers(nextCustomers); setStaff(nextStaff);
  };
  useEffect(() => { load().catch((e) => setError(e.message)); }, []);
  const addCreated = (item: OneTimeCode) => setCreated((items) => [...items, item]);
  const createCustomer = async () => {
    try {
      setError("");
      const displayName = customerName.trim() || `临时用户-${new Date().toLocaleString("zh-CN", { hour12: false })}`;
      const value = await api.createAccessCode(displayName, quota);
      addCreated({ id: value.id, name: displayName, kind: "customer", code: value.code });
      setCustomerName(""); await load();
    } catch (e) { setError((e as Error).message); }
  };
  const createStaff = async () => {
    try {
      setError(""); const value = await api.createStaff(staffName.trim());
      addCreated({ id: value.id, name: staffName.trim(), kind: "staff", code: value.code });
      setStaffName(""); await load();
    } catch (e) { setError((e as Error).message); }
  };
  const staffAction = async (id: string, name: string, action: "reset-code" | "unbind-device" | "disable") => {
    try { const value = await api.staffAction(id, action); if (value.code) addCreated({ id, name, kind: "staff", code: value.code }); await load(); } catch (e) { setError((e as Error).message); }
  };
  const customerAction = async (id: string, name: string, action: "reset-code" | "unbind-device" | "disable" | "reactivate") => {
    try { const value = await api.accessCodeAction(id, action); if (value?.code) addCreated({ id, name, kind: "customer", code: value.code }); await load(); } catch (e) { setError((e as Error).message); }
  };
  return <section className="management-page">
    <div className="code-create"><div><h2>内部员工固定码</h2><p>每位员工独立固定码，首次登录绑定设备。</p></div><input aria-label="员工姓名" placeholder="员工姓名" value={staffName} onChange={(e) => setStaffName(e.target.value)} /><button disabled={!staffName.trim()} onClick={createStaff}>创建员工固定码</button></div>
    <div className="code-create"><div><h2>客户临时访问码</h2><p>首次使用激活24小时，限制额度并绑定单设备。</p></div><input aria-label="客户备注" placeholder="客户备注（可留空）" value={customerName} onChange={(e) => setCustomerName(e.target.value)} /><input aria-label="固定额度" type="number" min="1" value={quota} onChange={(e) => setQuota(Number(e.target.value))} /><button onClick={createCustomer}>创建临时访问码</button></div>
    {created.length > 0 && <div className="created-code-list" aria-label="本次创建的访问码">{created.map((item, index) => <div className="created-code" key={`${item.id}-${index}`}><span>{item.kind === "staff" ? "员工固定码" : "临时访问码"} · {item.name}</span><b>{item.code}</b><button onClick={() => navigator.clipboard.writeText(item.code)}>复制</button></div>)}</div>}
    {error && <p className="management-error">{error}</p>}
    <h2>内部员工</h2><div className="management-table"><table><thead><tr><th>员工</th><th>状态</th><th>设备</th><th>最后使用</th><th>操作</th></tr></thead><tbody>{staff.map((item) => <tr key={item.id}><td>{item.display_name}</td><td>{item.status}</td><td>{item.trusted_device_hash ? "已绑定" : "未绑定"}</td><td>{item.last_seen_at ? new Date(item.last_seen_at).toLocaleString() : "—"}</td><td><button onClick={() => staffAction(item.id, item.display_name, "reset-code")}>重置访问码</button><button onClick={() => staffAction(item.id, item.display_name, "unbind-device")}>解除设备绑定</button><button onClick={() => staffAction(item.id, item.display_name, "disable")}>禁用</button></td></tr>)}</tbody></table></div>
    <h2>临时用户</h2><div className="management-table"><table><thead><tr><th>客户</th><th>状态</th><th>额度</th><th>激活时间</th><th>到期时间</th><th>周期</th><th>操作</th></tr></thead><tbody>{customers.map((item) => <tr key={item.id}><td>{item.display_name}</td><td>{item.status}</td><td>{item.quota_used}/{item.quota_total}</td><td>{item.activated_at ? new Date(item.activated_at).toLocaleString() : "首次使用后"}</td><td>{item.expires_at ? new Date(item.expires_at).toLocaleString() : "—"}</td><td>{item.cycle_number}</td><td><button onClick={() => customerAction(item.id, item.display_name, "reset-code")}>重置访问码</button><button onClick={() => customerAction(item.id, item.display_name, "unbind-device")}>解除设备绑定</button><button onClick={() => customerAction(item.id, item.display_name, "reactivate")}>重新激活</button><button onClick={() => customerAction(item.id, item.display_name, "disable")}>禁用</button></td></tr>)}</tbody></table></div>
  </section>;
}