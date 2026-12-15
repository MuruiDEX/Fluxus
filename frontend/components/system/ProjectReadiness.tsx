"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Agent, Approval, Project } from "@/lib/domain/types";
import { Card } from "@/components/system/ui";

type Connection = { id: string; name: string; enabled: boolean; model: string; tariff: object | null };
type Routing = { routingEnabled: boolean; selections: {
  agentId: string | null; connectionId: string | null; model: string | null;
}[] };
type DesktopStatus = {
  lastSeenAt: string; read: boolean; write: boolean; pendingLocalApprovals: number; recoveryRequired: number;
};

export function ProjectReadiness({ businessId, project, agents, approvals }: {
  businessId: string; project: Project; agents: readonly Agent[]; approvals: readonly Approval[];
}) {
  const [providers, setProviders] = useState<{ rows: Connection[]; routing: Routing } | null>(null);
  const [desktop, setDesktop] = useState<DesktopStatus | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const base = `/api/v1/businesses/${encodeURIComponent(businessId)}`;
    const options = { signal: controller.signal };
    void Promise.all([api<Connection[]>(`${base}/providers`, options),
      api<Routing>(`${base}/providers/selection`, options)]).then(([rows, routing]) => {
      if (!controller.signal.aborted) setProviders({ rows, routing });
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    void api<DesktopStatus | null>(`${base}/runtime/devices/project-status/${encodeURIComponent(project.id)}`, options)
      .then((result) => { if (!controller.signal.aborted) setDesktop(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [businessId, project.id, revision]);

  const roster = project.teamIds.map((id) => agents.find((agent) => agent.id === id));
  const pending = approvals.filter((item) => item.projectId === project.id && item.status === "pending").length;
  const defaultId = providers?.routing.selections.find((item) => item.agentId === null)?.connectionId;
  const defaultConnection = providers?.rows.find((row) => row.enabled && row.id === defaultId);
  const models = providers?.routing.routingEnabled && roster.flatMap((agent) => {
    if (!agent) return [];
    const selection = providers.routing.selections.find((row) => row.agentId === agent.id);
    const connection = selection?.connectionId
      ? providers.rows.find((row) => row.enabled && row.id === selection.connectionId) : defaultConnection;
    const state = !connection ? "No enabled connection" : selection?.model && selection.model !== connection.model
      ? `${selection.model} · tariff and availability not verified here`
      : `${connection.model}${connection.tariff ? " · tariff configured" : " · tariff missing"}`;
    return [{ agent, state }];
  });
  return <Card className="mt-3 p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-heading-sm font-semibold">Project readiness</h2>
      <button className="rounded-control text-caption font-medium text-brand underline" onClick={() => {
        setFailed(false); setProviders(null); setDesktop(undefined); setRevision((current) => current + 1);
      }}>Refresh readiness</button>
    </div>
    <p className="mt-1 text-caption text-fg-muted">Saved configuration only. The engine checks access, budget and availability when work starts.</p>
    {failed && <p role="status" className="mt-2 text-caption text-warning-fg">Some readiness checks are unavailable. Refresh to try again.</p>}
    <dl className="mt-3 divide-y divide-line text-caption">
      <div className="grid gap-1 py-2 sm:grid-cols-2"><dt className="font-medium">Provider and Team Lead</dt>
        <dd><Link className="text-brand underline" href="/settings#models">{!providers ? "Not verified"
          : !providers.routing.routingEnabled ? "Uses deployment-wide routing"
          : defaultConnection ? `${defaultConnection.name} · ${defaultConnection.model}${defaultConnection.tariff ? "" : " · tariff missing"}`
          : "Required for managed routing · choose an enabled default"}</Link></dd></div>
      <div className="grid gap-1 py-2 sm:grid-cols-2"><dt className="font-medium">Assigned agents</dt>
        <dd>{roster.length ? `${roster.filter((agent) => agent?.hired).length} active of ${roster.length} assigned` : "No agents assigned"}
          {models && models.map(({agent, state}) => <div key={agent.id}>
            <Link className="text-brand underline" href={`/agents/${encodeURIComponent(agent.id)}`}>{agent.name}</Link> · {state}
          </div>)}</dd></div>
      <div className="grid gap-1 py-2 sm:grid-cols-2"><dt className="font-medium">Project AI budget</dt>
        <dd>{project.aiBudget > 0 ? `$${project.aiSpent.toFixed(2)} spent of $${project.aiBudget.toFixed(2)}` : "No project ceiling set"} · Edit project to change</dd></div>
      <div className="grid gap-1 py-2 sm:grid-cols-2"><dt className="font-medium">Project approvals</dt>
        <dd><Link className="text-brand underline" href="/approvals">{pending ? `${pending} pending in the loaded approvals` : "Open approvals to review outstanding decisions"}</Link></dd></div>
      <div className="grid gap-1 py-2 sm:grid-cols-2"><dt className="font-medium">Desktop · required for local file tasks</dt>
        <dd>{desktop ? <>
          <p>Bound to this project · Read {desktop.read ? "on" : "off"} · Write {desktop.write ? "on" : "off"}</p>
          <p>Last device heartbeat: {new Date(desktop.lastSeenAt).toLocaleString()}</p>
          <p>{desktop.pendingLocalApprovals} local write approvals · {desktop.recoveryRequired} need recovery</p>
        </> : desktop === null ? "No active device binding for this account and project." : "Not verified"}
          <p className="text-fg-muted">Check the local folder and runtime connection in Fluxus Desktop.</p>
        </dd></div>
    </dl>
  </Card>;
}
