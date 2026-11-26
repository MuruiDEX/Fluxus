"use client";

import Link from "next/link";
import { useContext, useId, useImperativeHandle, useMemo, useRef, useState } from "react";
import { GitBranch, Scan, Crosshair, Minus, Plus, Workflow } from "lucide-react";
import { Avatar } from "@/components/system/badges";
import { ResolvedCapabilities } from "@/components/system/ResolvedCapabilities";
import { positionTasks } from "@/lib/office-layout";
import type { ApiActiveAttempt } from "@/lib/api";
import type { WorkflowModel, WorkflowTaskView } from "@/lib/workflow";
import { OfficeFeed, ObservationList } from "./OfficeFeed";

const nodeWidth = 162;
const nodeHeight = 90;
const stepX = 196;
const stepY = 106;
const margin = 16;

const laneLabels: Record<WorkflowTaskView["lane"], string> = {
  ready: "Queued",
  running: "Running",
  waiting_dependency: "Blocked",
  waiting_user: "Awaiting approval",
  completed: "Completed",
  attention: "Needs attention",
};

function taskLabel(view: WorkflowTaskView, unresolved: boolean) {
  if (view.knownStatus === "failed") return "Failed";
  if (view.knownStatus === "waiting_assets") return "Awaiting assets";
  if (unresolved && view.lane === "waiting_dependency") return "Unresolved dependency";
  return laneLabels[view.lane];
}

function ownerLabel(view: WorkflowTaskView, model: WorkflowModel, attempt?: ApiActiveAttempt) {
  if (attempt && attempt.agentId !== view.owner?.id) return attempt.agentId;
  if (view.owner) return view.owner.name;
  if (model.agentsAvailability === "loading") return "Owner loading";
  return model.agentsAvailability === "available" ? "Unassigned" : "Owner unavailable";
}

function TaskInspector({ view, model, attempt, select }: {
  view: WorkflowTaskView; model: WorkflowModel; attempt?: ApiActiveAttempt; select: (id: string) => void;
}) {
  const { task } = view;
  const owner = !attempt || attempt.agentId === view.owner?.id ? view.owner : null;
  const agentId = attempt?.agentId ?? owner?.id;
  return <section aria-label="Task inspector" className="office-inspector">
    <div>
      <p className="text-label font-semibold text-brand">Task inspector</p>
      <h4 className="mt-1 text-heading-sm font-semibold">{task.title}</h4>
      <p className="text-caption text-fg-muted">{owner ? <Link href={`/agents/${encodeURIComponent(owner.id)}`}>{owner.name} · {owner.role} · Permissions</Link> : ownerLabel(view, model, attempt)} · {attempt?.status ?? view.rawStatus.replaceAll("_", " ")}</p>
      {view.note && <p className="mt-2 text-caption">{view.note}</p>}
    </div>
    <dl>
      {attempt && <><dt>Active attempt</dt><dd>Generation {attempt.generation} · {attempt.status} · {owner?.id === attempt.agentId ? owner.name : attempt.agentId}</dd></>}
      <dt>Prerequisites</dt><dd>{task.dependsOn.length === 0 ? "Independent task" : task.dependsOn.map(id => {
        const parent = model.tasks.find(entry => entry.task.id === id);
        return parent ? <button key={id} type="button" onClick={() => select(parent.viewKey)}>{parent.task.title}</button> : <span key={id}>{id} · unavailable </span>;
      })}</dd>
      <dt>Agent tools</dt><dd>{owner?.tools.join(", ") || "None listed on profile"}</dd>
      <dt>Task cost (all attempts)</dt><dd>{task.costAccrued.toLocaleString("en-US", {style:"currency", currency:"USD", maximumFractionDigits:6})}
        {task.attempts !== undefined && ` · ${task.attempts} failed attempts`}</dd>
      {(task.approvalGateId || view.gate) && <><dt>Approval</dt><dd><Link href={model.approvals.href}>{view.gateState} · Open approvals</Link></dd></>}
      {task.summary && <><dt>{view.knownStatus === "completed" ? "Output summary" : "Task summary"}</dt><dd>{task.summary}</dd></>}
    </dl>
    {model.mode === "live" && agentId && <ResolvedCapabilities key={agentId} businessId={task.businessId} agentId={agentId} />}
    <ObservationList model={model} taskId={task.id} activeGeneration={attempt?.generation} />
  </section>;
}

export function OfficeGraph({model, agentId, clearFilter, activeAttempts}: {
  model: WorkflowModel; agentId: string | null; clearFilter: () => void; activeAttempts?: readonly ApiActiveAttempt[];
}) {
  const marker = useId().replaceAll(":", "");
  const feed = useContext(OfficeFeed);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{x:number; y:number; left:number; top:number} | null>(null);
  const [selectedKey, setSelected] = useState<string | null>(null);
  const [lane, setLane] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const nodes = useMemo(() => {
    const positions = positionTasks(model.tasks.map(view => view.task));
    return model.tasks.map((view, i) => ({view, ...positions[i]}))
      .sort((a, b) => a.column - b.column || a.row - b.row);
  }, [model.tasks]);
  const graph = useMemo(() => {
    const hidden = new Set<string>();
    const states = new Set<string>();
    const rows = new Map<number, number>();
    const visible = nodes.flatMap(node => {
      const { id, dependsOn } = node.view.task;
      const attempt = activeAttempts?.find(item => item.taskId === id);
      let state: WorkflowTaskView["lane"] | "awaiting_update" = node.view.lane;
      if (attempt) state = "running";
      else if (activeAttempts && state === "running") state = "awaiting_update";
      else if (state === "ready" && activeAttempts?.some(item => dependsOn.includes(item.taskId))) state = "waiting_dependency";
      states.add(state);
      if (!node.unresolved && dependsOn.length && dependsOn.every(key => hidden.has(key) || collapsed.has(key))) {
        hidden.add(id);
        return [];
      }
      if (agentId && (attempt?.agentId ?? node.view.owner?.id) !== agentId) return [];
      if (lane && state !== lane) return [];
      const row = rows.get(node.column) ?? 0;
      rows.set(node.column, row + 1);
      return [{...node, state, attempt, x: margin + (1 + node.column) * stepX, y: margin + row * stepY}];
    });
    const byId = new Map(visible.map(node => [node.view.task.id, node]));
    const parents = new Set(nodes.flatMap(node => node.view.task.dependsOn));
    return {visible, byId, parents, states, width: visible.reduce((n, p) => Math.max(n, p.x + nodeWidth + margin), stepX),
      height: visible.reduce((n, p) => Math.max(n, p.y + nodeHeight + margin), nodeHeight + 2 * margin)};
  }, [nodes, collapsed, agentId, lane, activeAttempts]);
  const selectedNode = graph.visible.find(node => node.view.viewKey === selectedKey);
  const selected = selectedNode?.view;
  const leadY = (graph.height - nodeHeight) / 2;
  function focusNode(key: string) {
    const button = document.getElementById(marker + key);
    button?.focus({preventScroll:true});
    button?.scrollIntoView({block:"nearest", inline:"center"});
  }
  function reveal(key: string) {
    clearFilter();
    setLane("");
    setCollapsed(new Set());
    setSelected(key);
    requestAnimationFrame(() => focusNode(key));
  }
  function fit() {
    if (!viewport.current) return;
    setZoom(Math.min(1, viewport.current.clientWidth / graph.width, viewport.current.clientHeight / graph.height));
    viewport.current.scrollTo(0, 0);
  }
  useImperativeHandle(feed?.revealNode ?? null, () => reveal);
  if (!model.tasks.length) return null;
  return <section className="office-map flux-panel" aria-label="Dependency map">
    <header>
      <div className="flex items-center gap-2"><GitBranch size={18} className="text-brand" aria-hidden="true" /><h3 className="text-body font-semibold">Dependency map</h3></div>
      <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Filter map by task state" className="office-map-filter" value={lane} onChange={event => setLane(event.target.value)}>
        <option value="">All states</option>
        {model.lanes.filter(l => graph.states.has(l.key) || lane === l.key).map(l => <option key={l.key} value={l.key}>{l.label}</option>)}
        {(graph.states.has("awaiting_update") || lane === "awaiting_update") && <option value="awaiting_update">Awaiting task update</option>}
      </select>
      <div className="office-map-controls">
        <button aria-label="Zoom out" title="Zoom out" disabled={zoom <= .25} onClick={() => setZoom(Math.max(.25, zoom - .25))}><Minus size={15}/></button>
        <button aria-label="Zoom in" title="Zoom in" disabled={zoom >= 1.75} onClick={() => setZoom(Math.min(1.75, zoom + .25))}><Plus size={15}/></button>
        <button aria-label="Fit to view" title="Fit to view" onClick={fit}><Scan size={15}/></button>
        <button aria-label="Focus selected task or first visible agent task" title="Focus task" disabled={!graph.visible.length} onClick={() => {
          const key = selected?.viewKey ?? graph.visible[0].view.viewKey;
          setSelected(key); focusNode(key);
        }}><Crosshair size={15}/></button>
      </div></div>
    </header>
    <div ref={viewport} tabIndex={0} role="region" aria-label="Task branches" className="office-map-viewport" style={{height:graph.height + 3}}
      onPointerDown={event => {
        if (event.pointerType !== "mouse" || event.button !== 0 || (event.target as Element).closest("button,a")) return;
        const el = event.currentTarget;
        drag.current = {x:event.clientX, y:event.clientY, left:el.scrollLeft, top:el.scrollTop};
        el.setPointerCapture(event.pointerId);
      }} onPointerMove={event => {
        if (drag.current) event.currentTarget.scrollTo(drag.current.left + drag.current.x - event.clientX, drag.current.top + drag.current.y - event.clientY);
      }} onLostPointerCapture={() => {drag.current = null;}}>
      <div className="office-map-bounds" style={{width:graph.width * zoom, height:graph.height * zoom}}>
        <div className="office-map-plane" style={{width:graph.width, height:graph.height, transform:`scale(${zoom})`}}>
          <svg className="office-map-lines" width={graph.width} height={graph.height} aria-hidden="true">
            <defs><marker id={marker} markerWidth="5" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L5 3L0 6" fill="context-stroke" /></marker></defs>
            {graph.visible.flatMap(node => {
              const dependencies = node.view.task.dependsOn;
              const sources = dependencies.length ? dependencies.flatMap(id => collapsed.has(id) ? [] : graph.byId.get(id) ?? []) : [{x:margin, y:leadY}];
              return sources.map((parent,i) => {
                const x = parent.x + nodeWidth, y = parent.y + nodeHeight / 2;
                const end = node.y + nodeHeight / 2, mid = (x + node.x) / 2;
                const highlighted = selectedKey === node.view.viewKey || ("view" in parent && selectedKey === parent.view.viewKey);
                return <path key={node.view.viewKey + "-" + i} data-state={node.state} data-highlighted={highlighted} strokeDasharray={dependencies.length ? undefined : "3 4"}
                  d={`M${x} ${y} C${mid} ${y},${mid} ${end},${node.x} ${end}`} markerEnd={`url(#${marker})`}/>;
              });
            })}
          </svg>
          <Link className="office-map-lead" style={{left:margin, top:leadY}} href={model.teamLead.href}>
            <Workflow size={22} aria-hidden="true"/><span><small>Team Lead</small><strong>{model.teamLead.agent?.name ?? "Unconfirmed"}</strong></span>
          </Link>
          {graph.visible.map(({view,x,y,unresolved,state,attempt}) => <button key={view.viewKey} id={marker + view.viewKey}
            type="button" className="office-map-node" data-state={state} aria-pressed={selected === view}
            onClick={() => setSelected(view.viewKey)} style={{left:x,top:y}}>
            <div className="flex min-w-0 items-center gap-1.5">
              {view.owner && (!attempt || attempt.agentId === view.owner.id) && <Avatar name={view.owner.name} hue={view.owner.avatarHue} size={18} />}
              <small>{ownerLabel(view, model, attempt)}</small>
            </div>
            <strong>{view.task.title}</strong>
            <span>{attempt ? `Running · Gen ${attempt.generation}` : state === "awaiting_update" ? "Awaiting task update" : state !== view.lane ? "Blocked" : taskLabel(view, unresolved)}</span>
          </button>)}
        </div>
      </div>
    </div>
    {!graph.visible.length && <p className="px-4 py-2 text-caption text-fg-muted">No tasks match these filters.</p>}
    <footer>
      <span>{graph.visible.length} of {model.tasks.length} tasks</span>
      {model.mode === "demo" && <span>{model.counts.running} running in simulation</span>}
      {selected && graph.parents.has(selected.task.id) && <button onClick={() => setCollapsed(current => {
        const next = new Set(current);
        if (next.has(selected.task.id)) next.delete(selected.task.id); else next.add(selected.task.id);
        return next;
      })}>{collapsed.has(selected.task.id) ? "Expand branch" : "Collapse branch"}</button>}
      {collapsed.size > 0 && <button onClick={() => setCollapsed(new Set())}>Show all branches</button>}
      {model.review.href && <Link href={model.review.href}>{model.review.label}</Link>}
      <Link href={model.brain.href}>Business Brain</Link>
    </footer>
    {selected && <TaskInspector view={selected} model={model} attempt={selectedNode?.attempt} select={reveal}/>}
  </section>;
}
