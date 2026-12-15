"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { apiListUsage, type ApiProjectRun, type ApiUsagePage, type ApiUsageRecord } from "@/lib/api";
import { useOfficeFeed } from "@/components/workflow/OfficeFeed";
import type { Agent, Approval, Task } from "@/lib/domain/types";
import { formatWhen } from "@/lib/live/datetime";

type Scope = {businessId: string; projectId: string};
type Usage = {
  total:number;
  items:Pick<ApiUsageRecord, "businessId" | "projectId" | "totalTokens">[];
  summary:Pick<ApiUsagePage["summary"], "confirmedCost" | "estimatedCost" | "unknownCount">;
};

export function UsageDetails({businessId,projectId,usage}:Scope & {usage:Usage}) {
  const rows = usage.items.filter(x=>x.businessId===businessId && x.projectId===projectId);
  const tokens = rows.reduce((sum,row)=>sum+row.totalTokens,0);
  return <div className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
    <span>{tokens.toLocaleString("en-US")} recorded tokens · {rows.length} of {usage.total} calls</span>
    <span>${usage.summary.confirmedCost} confirmed</span>
    <span>${usage.summary.estimatedCost} estimated</span>
    <span>{usage.summary.unknownCount} unknown costs</span>
  </div>;
}

export function ProjectActivity({businessId,projectId,agents,tasks,approvals,run,onRefresh}:Scope & {
  tasks:Task[]; agents:Agent[]; approvals:Approval[] | null; run?:ApiProjectRun | null; onRefresh:()=>void;
}) {
  const {feed,refresh} = useOfficeFeed(businessId,projectId);
  const history = feed!.history;
  const events = useSyncExternalStore(history.subscribe,history.snapshot,history.snapshot);
  const [usage,setUsage] = useState<ApiUsagePage | null>(null);
  const [failed,setFailed] = useState(false);
  const [tick,reload] = useState(0);
  const active = run?.state==="running" || run?.state==="waiting_approval" || tasks.some(t=>t.status==="working");
  useEffect(()=>{
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    async function read() {
      if (!document.hidden) {
        if (tick || active) refresh();
        try {
          const page=await apiListUsage(businessId,{projectId,limit:50},{signal:controller.signal});
          if (!controller.signal.aborted) {setUsage(page);setFailed(!page.summary);}
        } catch { if (!controller.signal.aborted) setFailed(true); }
      }
      if (active && !controller.signal.aborted) timeout=setTimeout(read,10000);
    }
    void read();
    return ()=>{controller.abort();clearTimeout(timeout);};
  },[businessId,projectId,run?.version,active,refresh,tick]);
  const pending=approvals?.filter(a=>a.status==="pending");
  const owner=(id:string|null)=>agents.find(a=>a.id===id)?.name;
  const title=(id:string|null)=>tasks.find(t=>t.id===id)?.title;
  return <section aria-label="Execution activity" className="space-y-2 rounded-control border border-line bg-surface-sunken p-3 text-caption">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>Execution · {run?.state.replaceAll("_"," ") ?? "Status unavailable"}</strong>
      <button type="button" className="font-semibold text-brand" onClick={()=>{onRefresh();reload(n=>n+1);}}>Refresh activity</button>
    </div>
    {run?.activeAttempts?.map(item=><p key={item.taskId} className="break-words font-semibold">
      {owner(item.agentId) ?? "Assigned agent"} · {title(item.taskId) ?? "Working"} · attempt {item.generation}
    </p>)}
    {run?.reasonCode && <p className="text-warning-fg">Run update · {run.reasonCode.replaceAll("_"," ")}</p>}
    {pending ? pending.map(item=><Link key={item.id} className="block break-words text-brand underline" href="/approvals">
      Review pending approval · {item.title}
    </Link>) : <p>Approvals not loaded</p>}
    {failed ? <p>Usage unavailable · refresh to retry</p> : usage?.summary ?
      <UsageDetails usage={usage} businessId={businessId} projectId={projectId}/> : <p>Loading recorded usage…</p>}
    {events.refreshError && <p>History refresh failed. Previously loaded events may be out of date.</p>}
    {events.loaded && !events.items.length && <p>No execution events recorded.</p>}
    <ol className="max-h-44 divide-y divide-line overflow-auto">
      {events.items.map(event=><li key={event.id} className="flex flex-wrap justify-between gap-1 py-1.5">
        <div className="min-w-0 break-words">
          <span className="font-semibold">{owner(event.actorAgentId)} {event.toolName ?? event.kind.replaceAll("_"," ")}</span>
          {" · "}{event.status.replaceAll("_"," ")} {event.model}
          {event.taskId && <span className="block text-fg-muted">{title(event.taskId)}</span>}
        </div>
        <time title={event.occurredAt} className="text-fg-muted">{formatWhen(event.occurredAt)}</time>
      </li>)}
    </ol>
    {events.nextCursor && <button type="button" disabled={!!events.busy} onClick={history.older} className="underline">
      {events.olderError ? "Retry earlier events" : "Show earlier events"}
    </button>}
  </section>;
}
