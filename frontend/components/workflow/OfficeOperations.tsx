"use client";

import { useContext, useEffect, useImperativeHandle, useState, type ReactNode } from "react";
import Link from "next/link";
import { Radio } from "lucide-react";
import { OfficeFeed, ObservationList } from "./OfficeFeed";
import { FinalReportView } from "@/components/system/PlanDriver";
import { OfficeActivity } from "@/components/workflow/WorkflowView";
import { Badge } from "@/components/system/badges";
import { apiGetBrief, apiGetProjectWorkflow, apiListUsage, type ApiBrief } from "@/lib/api";
import { useActivity } from "@/lib/store/app";
import { useLiveActivity } from "@/lib/store/live";
import { buildWorkflowActivity, type WorkflowModel } from "@/lib/workflow";
import { formatWhen } from "@/lib/live/datetime";

const tabs = ["Activity", "Conversation", "Tools", "Human input", "Results"] as const;
type Scope = { businessId: string; projectId: string };
type Read<T> = { status: "loading" | "error" } | { status: "ready"; data: T };

function useOfficeRead<T>(scope: Scope, read: (scope: Scope, signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<Read<T>>({ status: "loading" });
  const { businessId, projectId } = scope;
  useEffect(() => {
    const controller = new AbortController();
    void read({ businessId, projectId }, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ status: "ready", data }); },
      () => { if (!controller.signal.aborted) setResult({ status: "error" }); },
    );
    return () => controller.abort();
  }, [businessId, projectId, read]);
  return result;
}

export async function readOfficeBrief({ businessId, projectId }: Scope, signal: AbortSignal) {
  const opts = { signal };
  const { briefId } = await apiGetProjectWorkflow(businessId, projectId, opts);
  if (!briefId || signal.aborted) return null;
  const brief = await apiGetBrief(businessId, briefId, opts);
  return brief.id === briefId && brief.businessId === businessId && brief.projectId === projectId ? brief : null;
}

export function officeIntakeMessages(brief: ApiBrief) {
  const answers = new Map<string, string>();
  for (const entry of brief.answers) {
    if (!entry || typeof entry !== "object") continue;
    const { question_id, text } = entry as Record<string, unknown>;
    if (typeof question_id === "string" && typeof text === "string") answers.set(question_id, text);
  }
  return brief.questions.map(({ id, text }) => ({ id, question: text, answer: answers.get(id) }));
}

function Conversation({ scope, goal }: { scope: Scope | null; goal: string | null }) {
  return (
    <div className="space-y-3">
      {goal && <Message label="Project goal">{goal}</Message>}
      {scope ? <BriefMessages scope={scope} /> : <PanelNote>Persisted conversations are available for LIVE project intake.</PanelNote>}
      <PanelNote>Private agent conversations and model transcripts are unavailable.</PanelNote>
    </div>
  );
}

function BriefMessages({ scope, pendingOnly = false }: { scope: Scope; pendingOnly?: boolean }) {
  const result = useOfficeRead(scope, readOfficeBrief);
  if (result.status === "loading") return <PanelNote>Loading Team Lead intake…</PanelNote>;
  if (result.status === "error") return <PanelNote>Team Lead intake couldn&apos;t be loaded.</PanelNote>;
  const brief = result.status === "ready" ? result.data : null;
  const messages = brief ? officeIntakeMessages(brief) : [];
  const visible = pendingOnly
    ? messages.filter(({ answer }) => brief?.status === "questions_ready" && !answer)
    : messages;
  if (visible.length === 0) {
    return <PanelNote>{pendingOnly ? "No unanswered Team Lead questions." : "No saved Team Lead questions for this project."}</PanelNote>;
  }
  return (
    <ul className="space-y-2">
      {visible.map(({ id, question, answer }) => (
        <li key={id} className="space-y-2">
          <Message label="Team Lead">{question}</Message>
          {answer && <Message label="Human response">{answer}</Message>}
        </li>
      ))}
    </ul>
  );
}

async function readModelCalls({ businessId, projectId }: Scope, signal: AbortSignal) {
  const { items } = await apiListUsage(businessId, { projectId, limit: 8 }, { signal });
  return items.filter((row) => row.businessId === businessId && row.projectId === projectId)
    .map(({ id, model, provider, taskId, agentId, occurredAt, usageStatus }) => ({
      id, model, provider, taskId, agentId, occurredAt, usageStatus,
    }));
}

function ModelCalls({ scope, model }: { scope: Scope; model: WorkflowModel }) {
  const result = useOfficeRead(scope, readModelCalls);
  if (result.status === "loading") return <PanelNote>Loading model usage…</PanelNote>;
  if (result.status === "error") return <PanelNote>Model usage couldn&apos;t be loaded.</PanelNote>;
  if (result.status !== "ready" || !result.data.length) return <PanelNote>No model usage recorded for this project.</PanelNote>;
  return (
    <ul aria-label="Recent model usage" className="divide-y divide-line-subtle">
      {result.data.map((row) => {
        const task = model.tasks.find((view) => view.task.id === row.taskId);
        const owner = row.agentId && task?.owner?.id === row.agentId ? task.owner.name : null;
        return (
          <li key={row.id} className="py-2 text-caption">
            <p className="break-words font-semibold text-fg">{row.provider} · {row.model}</p>
            {task && <p className="break-words text-fg-muted">{task.task.title}{owner && ` · ${owner}`}</p>}
            <p className="text-fg-muted">{formatWhen(row.occurredAt)} · {row.usageStatus} cost</p>
          </li>
        );
      })}
    </ul>
  );
}

function readResults({businessId, projectId}: Scope, signal: AbortSignal) {
  return apiGetProjectWorkflow(businessId, projectId, {signal});
}

function ProjectResults({scope}: {scope: Scope}) {
  const result = useOfficeRead(scope, readResults);
  if (result.status === "error") return <PanelNote>Project report unavailable. Reopen Results to retry.</PanelNote>;
  if (result.status !== "ready") return <PanelNote>Loading project report…</PanelNote>;
  const final = result.data.finalization;
  if (!final || final.projectId !== scope.projectId) return <PanelNote>No finalized report for this project.</PanelNote>;
  return <FinalReportView result={final} />;
}

function HumanInput({ model, scope }: { model: WorkflowModel; scope: Scope | null }) {
  const missing = model.tasks.filter(({ knownStatus }) => knownStatus === "waiting_assets");
  const failed = model.tasks.filter(({ lane }) => lane === "attention");
  return (
    <div className="space-y-3">
      {model.approvals.state === "loading" || model.approvals.state === "unavailable" ? (
        <PanelNote>{model.approvals.state === "loading" ? "Loading approval requests…" : "Approval requests are unavailable."}</PanelNote>
      ) : model.approvals.pending.length > 0 ? (
        <ul className="space-y-2">
          {model.approvals.pending.slice(0, 4).map((approval) => (
            <li key={approval.id}><Message label="Approval requested">{approval.title}</Message></li>
          ))}
        </ul>
      ) : <PanelNote>No pending approvals in the loaded project data.</PanelNote>}
      <Link href={model.approvals.href} className="text-caption font-semibold text-brand underline">Open approval inbox</Link>
      {missing.length > 0 && <Message label="Missing inputs">{missing.map(({ task }) => task.title).join(", ")}</Message>}
      {failed.length > 0 && <Message label="Needs review">{failed.map(({ task }) => task.title).join(", ")}</Message>}
      {(missing.length > 0 || failed.length > 0) && model.goal.href && (
        <Link href={model.goal.href} className="block text-caption font-semibold text-brand underline">Inspect project tasks</Link>
      )}
      {scope && <BriefMessages scope={scope} pendingOnly />}
      {model.mode === "live" && <PanelNote>Eligible retries appear in the run controls.</PanelNote>}
    </div>
  );
}

function Message({ label, children }: { label: string; children: ReactNode }) {
  return <div className="rounded-control border border-line bg-surface-sunken p-2.5 text-caption">
    <p className="font-semibold text-fg">{label}</p>
    <p className="mt-1 whitespace-pre-wrap break-words text-fg-muted">{children}</p>
  </div>;
}

function PanelNote({ children }: { children: ReactNode }) {
  return <p className="text-caption text-fg-muted">{children}</p>;
}

function LiveActivity({ businessId, projectId }: Scope) {
  const id = useLiveActivity((state) => state.businessId);
  const status = useLiveActivity((state) => state.status);
  const storedProjectId = useLiveActivity((state) => state.projectId);
  const events = useLiveActivity((state) => state.events);
  const availability = status === "loading" || status === "idle" ? "loading"
    : status === "ready" && id === businessId && storedProjectId === projectId ? "available" : "unavailable";
  return <OfficeActivity activity={buildWorkflowActivity("live", "project", availability, events)} />;
}

function DemoActivity() {
  const events = useActivity((state) => state.events);
  return <OfficeActivity activity={buildWorkflowActivity("demo", "business", "available", events)} demoEvents={events} />;
}

export function OfficeOperations({ model, businessId }: { model: WorkflowModel; businessId?: string }) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Activity");
  const feed = useContext(OfficeFeed);
  useImperativeHandle(feed?.showProject ?? null, () => () => {
    setTab("Activity");
    requestAnimationFrame(() => document.getElementById("office-project-history")?.focus());
  }, []);
  const scope = businessId && model.project ? { businessId, projectId: model.project.id } : null;
  return (
    <aside id="office-operations" aria-labelledby="office-operations-title" className="flux-panel min-w-0 scroll-mt-4 space-y-3 rounded-card p-3.5">
      <header className="flex items-center gap-2">
        <span className="dashboard-assistant-icon"><Radio size={17} aria-hidden="true" /></span>
        <h2 id="office-operations-title" className="text-heading-sm font-semibold text-fg">Office operations</h2>
      </header>
      <div role="group" aria-label="Office operations view" className="grid grid-cols-2 gap-1">
        {tabs.map((item) => (
          <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)} className="office-tab">
            {item}
          </button>
        ))}
      </div>
      {tab === "Activity" && scope && <ObservationList model={model} />}
      {tab === "Activity" && (scope ? <LiveActivity {...scope} /> : <DemoActivity />)}
      {tab === "Conversation" && <><Conversation scope={scope} goal={model.goal.goal} />{scope && <ObservationList model={model} handoffsOnly />}</>}
      {tab === "Tools" && (
        <div className="space-y-2">
          <Badge tone="neutral">Execution metadata</Badge>
          <ObservationList model={model} toolsOnly />
          {scope ? <ModelCalls scope={scope} model={model} /> : <PanelNote>Model usage requires a LIVE project.</PanelNote>}
          <Link href="/integrations" className="inline-flex text-caption font-semibold text-brand underline">View integration permissions</Link>
        </div>
      )}
      {tab === "Human input" && <HumanInput model={model} scope={scope} />}
      {tab === "Results" && (scope ? <ProjectResults key={model.project?.status} scope={scope} /> : <PanelNote>Finalized reports require a LIVE project.</PanelNote>)}
    </aside>
  );
}
