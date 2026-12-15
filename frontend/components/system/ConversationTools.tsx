"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { FolderOpen } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Button, Input, Select, Textarea } from "./controls";

export type FileAttachment = { path: string[]; text: string; revision: string };
type Desktop = {
  explore?: (business: string, project: string, path?: string[]) => Promise<boolean>;
  onAttachment?: (listener: (data: { business: string; project: string; attachment: FileAttachment }) => void) => () => void;
};
function bridge() {
  return (window as Window & { fluxusDesktop?: Desktop }).fluxusDesktop;
}
const subscribe = () => () => {};
const connected = () => !!bridge()?.explore;
const server = () => false;

export function useLocalAttachment(businessId: string, projectId?: string) {
  const [file, setFile] = useState<FileAttachment>();
  useEffect(() => {
    if (!projectId) return;
    return bridge()?.onAttachment?.((data) => {
      if (data.business === businessId && data.project === projectId) setFile(data.attachment);
    });
  }, [businessId, projectId]);
  return { file, setFile };
}

export function LocalFiles({businessId, projectId, path, children}: {
  businessId: string; projectId: string; path?: string[]; children?: React.ReactNode;
}) {
  const available = useSyncExternalStore(subscribe, connected, server);
  const [failed, setFailed] = useState(false);
  if (!available) return children ?? null;
  return <>
    <button type="button" className="inline-flex items-center gap-1 break-all text-caption font-semibold text-brand hover:underline"
      onClick={async () => {
        try { setFailed(!await bridge()?.explore?.(businessId, projectId, path)); }
        catch { setFailed(true); }
      }}><FolderOpen size={15} />{children ?? "Project files"}</button>
    {failed && <span role="alert" className="text-caption text-danger-fg">Check project access in Desktop.</span>}
  </>;
}

export type Offer = {
  name: string; role: string; instructions: string; responsibilities: string[];
  capabilities: string[]; budget: string;
};
type Provider = {id: string; name: string; model: string; enabled: boolean};
const permissions = ["workspace.list","workspace.read","workspace.search","workspace.create",
  "workspace.edit","workspace.diff","knowledge.search","task.result"];

export function ReviewAgent({businessId, offer, route, model, confirm, disabled}: {
  businessId: string; offer: Offer; route: string; model: string; disabled: boolean;
  confirm: (draft: Offer & {connectionId: string; model: string}) => Promise<void>;
}) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [connection, setConnection] = useState(route);
  const [selectedModel, setModel] = useState(model);
  const [draft, setDraft] = useState(offer);
  const [issue, setIssue] = useState("");
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<Provider[]>("/api/v1/businesses/"+encodeURIComponent(businessId)+"/providers",
      {signal:controller.signal}).then((rows) => {
      const enabled = rows.filter((row) => row.enabled);
      setProviders(enabled);
      const current = enabled.find((row) => row.id === route) ?? (enabled.length === 1 ? enabled[0] : null);
      if (current) {
        setConnection(current.id);
        setModel(model || current.model);
      }
    }).catch(() => { if (!controller.signal.aborted) setIssue("Unable to load model connections."); });
    return () => controller.abort();
  }, [businessId, route, model]);
  return <form aria-label="Review agent proposal" className="space-y-3 rounded-card border border-line bg-surface p-4 text-caption"
    onSubmit={async (e) => {
      e.preventDefault();
      if (!approved || disabled) return;
      setIssue("");
      try {
        await confirm({...draft, responsibilities: draft.responsibilities.map(t=>t.trim()).filter(Boolean),
          connectionId: connection, model:selectedModel.trim()});
      } catch (err) {
        setApproved(false);
        setIssue(err instanceof ApiError ? err.message : "Check the saved conversation before retrying.");
      }
    }}>
    <h3 className="font-semibold text-body-sm">Review proposed agent</h3>
    <fieldset disabled={disabled} onChange={()=>setApproved(false)} className="grid gap-3 sm:grid-cols-2">
      <label>Name<Input required maxLength={200} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
      <label>Role<Input required maxLength={200} value={draft.role} onChange={e=>setDraft({...draft,role:e.target.value})}/></label>
      <label>Responsibilities · up to five lines<Textarea required rows={3} value={draft.responsibilities.join("\n")}
        onChange={e=>setDraft({...draft,responsibilities:e.target.value.split("\n")})}/></label>
      <label>System instructions<Textarea required rows={3} maxLength={900} value={draft.instructions}
        onChange={e=>setDraft({...draft,instructions:e.target.value})}/></label>
      <label>Provider<Select required value={connection} onChange={e=>{
        setConnection(e.target.value);setModel(providers.find(p=>p.id===e.target.value)?.model ?? "");
      }}><option value="">Select a connection</option>{providers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</Select></label>
      <label>Model<Input required maxLength={200} value={selectedModel} onChange={e=>setModel(e.target.value)}/></label>
      <label>Agent budget · USD<Input type="number" min="0.01" step="0.01" required value={draft.budget}
        onChange={e=>setDraft({...draft,budget:e.target.value})}/></label>
      <p className="text-fg-muted">Only checked permissions are granted. File changes still require local approval.</p>
      {permissions.map(p=><label key={p} className="flex items-center gap-2"><input type="checkbox" checked={draft.capabilities.includes(p)}
        onChange={e=>setDraft({...draft,capabilities:e.target.checked ? [...draft.capabilities,p] : draft.capabilities.filter(v=>v!==p)})}/>{p}</label>)}
    </fieldset>
    <label className="flex items-center gap-2"><input type="checkbox" checked={approved} disabled={disabled}
      onChange={e=>setApproved(e.target.checked)}/>I approve creating this permanent agent with these permissions and budget.</label>
    {issue && <p role="alert" className="text-danger-fg">{issue}</p>}
    <Button type="submit" disabled={disabled || !approved || !providers.some(p=>p.id===connection)}>Create agent and return to plan</Button>
  </form>;
}
