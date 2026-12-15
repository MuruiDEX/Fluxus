"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/system/controls";
import { ConversationPanel } from "@/components/system/ConversationPanel";
import { AgentOnboardingCard } from "@/components/system/AgentOnboardingCard";
import { DesktopProjectWorkspace } from "@/components/system/DesktopProjectWorkspace";
import { ProjectActivity } from "./ProjectActivity";
import { ProjectWorkflowPanel, useProjectWorkflow } from "@/components/system/PlanDriver";
import { ProjectEditButton } from "@/components/system/ProjectEdit";
import { ProjectReadiness } from "@/components/system/ProjectReadiness";
import { TaskEditButton } from "@/components/system/TaskEdit";
import { LiveBadge, PageHeader } from "@/components/system/ui";
import { readGoalParam } from "@/lib/intake-goal";
import { useLiveIntake } from "@/lib/store/intake";
import { useSession } from "@/lib/store/auth";
import { useLiveAgents, useLiveApprovals, useLiveProject, useLiveTasks } from "@/lib/store/live";
import type { ApiBrief } from "@/lib/api";

const templates = [
  ["Market research", "Compare three competitors and recommend a positioning opportunity."],
  ["Business strategy", "Compare growth options and recommend a measurable 90-day plan."],
  ["Marketing campaign", "Outline a campaign with audience, channels, milestones and measures."],
  ["Data analysis", "Analyze the figures in this brief and explain findings and limitations."],
  ["Software planning", "Turn the requirements into a delivery plan with risks and dependencies."],
  ["Content production", "Design a content plan and outline the first set of deliverables."],
] as const;

function BriefSummary({ brief }: { brief: ApiBrief }) {
  const summary = brief.summary ?? {};
  const sections = [
    ["Goal", summary.goal ?? brief.goal], ["Desired outcome", summary.desired_outcome],
    ["Context", summary.context], ["Success criteria", summary.success_criteria],
    ["Assumptions", summary.assumptions], ["Open questions", summary.open_questions],
  ] as const;
  return <dl className="grid gap-3 sm:grid-cols-2">
    {sections.map(([label, value]) => {
      const lines = typeof value === "string" ? [value]
        : Array.isArray(value) ? value.filter((line): line is string => typeof line === "string") : [];
      return lines.length > 0 && <div key={label} className="min-w-0">
        <dt className="text-caption font-semibold">{label}</dt>
        <dd className="whitespace-pre-wrap break-words text-body-sm text-fg-muted">{lines.join("\n")}</dd>
      </div>;
    })}
  </dl>;
}

function ProjectInConversation({ businessId, projectId }: { businessId: string; projectId: string }) {
  const project = useLiveProject((s) => s.project);
  const tasks = useLiveTasks((s) => s.key === `${businessId}/${projectId}` ? s.tasks : null);
  const agents = useLiveAgents((s) => s.businessId === businessId ? s.agents : null);
  const approvals = useLiveApprovals((s) => s.businessId === businessId ? s.approvals : null);
  const projectApprovals = approvals?.filter((item) => item.projectId === projectId) ?? [];
  const execution = useProjectWorkflow(businessId, projectId, true);
  useEffect(() => {
    void useLiveProject.getState().load(businessId, projectId);
    void useLiveTasks.getState().load(businessId, projectId);
    void useLiveAgents.getState().ensure(businessId);
    void useLiveApprovals.getState().load(businessId);
  }, [businessId, projectId]);
  const ready = project?.businessId === businessId && project.id === projectId;
  const canEdit = ready && !project.archived &&
    (execution.run.run?.state === "idle" || execution.run.run?.state === "paused");
  return <section aria-label="Project plan and execution" className="space-y-3 rounded-card border border-line p-3 sm:p-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="min-w-0 break-words text-heading-sm font-semibold">{ready ? project.title : "Project plan"}</h3>
      {canEdit && <ProjectEditButton businessId={businessId} project={project} />}
    </header>
    {ready && <DesktopProjectWorkspace key={projectId} businessId={businessId} projectId={projectId} />}
    {ready && <ProjectActivity businessId={businessId} projectId={projectId} run={execution.run.run}
      tasks={tasks ?? []} agents={agents ?? []} approvals={approvals ? projectApprovals : null}
      onRefresh={()=>void execution.refresh()} />}
    {tasks?.length ? <ul className="divide-y divide-line rounded-control border border-line">
      {tasks.map((task) => <li key={task.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <span className="break-words text-body-sm font-semibold">{task.title}</span>
          <p className="text-caption text-fg-muted">
            {agents?.find((agent) => agent.id === task.ownerAgentId)?.name ?? "Unassigned"}
            {" · "}{task.status.replaceAll("_", " ")}
          </p>
          {!!task.dependsOn.length && <p className="break-words text-caption text-fg-muted">
            Depends on {task.dependsOn.map((id) => tasks.find((item) => item.id === id)?.title ?? id).join(", ")}
          </p>}
          {task.status === "completed" && task.summary && <p className="break-words text-caption">{task.summary}</p>}
        </div>
        {canEdit && <TaskEditButton businessId={businessId} task={task} />}
      </li>)}
    </ul> : null}
    {ready && !execution.workflow?.finalization && <details className="text-caption">
      <summary className="cursor-pointer font-semibold">Execution readiness</summary>
      <ProjectReadiness businessId={businessId} project={project} agents={agents ?? []} approvals={projectApprovals} />
    </details>}
    <ProjectWorkflowPanel businessId={businessId} projectId={projectId} execution={execution} confirmStart
      agents={agents ?? []} tasks={tasks ?? []} approvals={projectApprovals} />
    <Link className="text-caption font-semibold text-brand underline"
      href={`/projects/${encodeURIComponent(projectId)}${execution.workflow?.briefId ? `?brief=${encodeURIComponent(execution.workflow.briefId)}` : ""}`}>
      Open project
    </Link>
  </section>;
}

export function LiveIntakeView({ businessId }: { businessId: string }) {
  const search = useSearchParams();
  const projectId = search.get("project") ?? undefined;
  const briefId = search.get("brief") ?? undefined;
  const workspaceBusiness = search.get("workspaceBusiness");
  const businesses = useSession((state) => state.businesses);
  const selectBusiness = useSession((state) => state.selectBusiness);
  const switching = !!projectId && !!workspaceBusiness && workspaceBusiness !== businessId;
  useEffect(() => {
    if (switching && businesses.includes(workspaceBusiness)) selectBusiness(workspaceBusiness);
  }, [businesses, selectBusiness, switching, workspaceBusiness]);
  if (switching) return <p role="status" className="text-caption text-fg-muted">
    {businesses.includes(workspaceBusiness) ? "Opening the project’s business…" : "Project business is unavailable in this session."}
  </p>;
  return <IntakeConversation key={JSON.stringify([businessId, projectId, briefId])}
    businessId={businessId} projectId={projectId} briefId={briefId} seed={readGoalParam(search)} />;
}

function IntakeConversation({ businessId, projectId, briefId, seed }: {
  businessId: string; projectId?: string; briefId?: string; seed: string;
}) {
  const router = useRouter();
  const saved = useLiveIntake((s) => s.records[businessId]);
  const { start, answer, plan, resume, clear } = useLiveIntake();
  const [previousPlan] = useState(!projectId && !briefId && saved?.phase === "done" ? saved.brief?.id : undefined);
  const relevant = saved && (briefId ? saved.brief?.id === briefId || !saved.brief
    : projectId ? saved.targetProjectId === projectId || saved.brief?.projectId === projectId
      : !saved.targetProjectId && (!previousPlan || saved.brief?.id !== previousPlan));
  const record = relevant ? saved : undefined;
  const brief = record?.brief;
  const phase = record?.phase ?? "idle";
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [restoring, setRestoring] = useState(!!briefId && saved?.brief?.id !== briefId);
  const busy = restoring || ["asking", "submitting", "planning"].includes(phase);
  const planned = phase === "done" ? record?.plan?.project.id ?? brief?.projectId : undefined;
  const currentProject = planned ?? projectId;
  const question = brief?.status === "questions_ready" && brief.questions.find((item) => !replies[item.id]);
  const error = phase === "error" ? record?.message : null;
  const missingAgent = phase === "error" && record?.errorCode === "no_eligible_agents";

  useEffect(() => {
    if (!briefId || useLiveIntake.getState().records[businessId]?.brief?.id === briefId) return;
    let mounted = true;
    void resume(businessId, briefId).finally(() => { if (mounted) setRestoring(false); });
    return () => { mounted = false; };
  }, [businessId, briefId, resume]);

  useEffect(() => {
    if (brief?.id && (brief.id !== briefId || (planned && planned !== projectId))) {
      const next = new URLSearchParams({ brief: brief.id, ...(currentProject ? { project: currentProject } : {}) });
      router.replace(`/projects/new?${next}`);
    }
  }, [planned, brief?.id, projectId, currentProject, briefId, router]);

  async function reply(text: string) {
    if (!brief || !question) return false;
    const next = { ...replies, [question.id]: text };
    if (brief.questions.every((item) => next[item.id])) {
      await answer(businessId, brief.id, brief.questions.map((item) => ({
        question_id: item.id, text: next[item.id],
      })));
      if (useLiveIntake.getState().records[businessId]?.phase !== "reviewing") return false;
    }
    setReplies(next);
    return true;
  }

  const restart = () => {
    clear(businessId);
    setReplies({});
    if (briefId) router.replace(projectId ? `/projects/new?project=${encodeURIComponent(projectId)}` : "/projects/new");
  };

  return <>
    <PageHeader title={projectId ? "Project conversation" : "New project"} badge={<LiveBadge />} />
    <ConversationPanel key={currentProject ?? "intake"} businessId={businessId} projectId={currentProject}
      seed={seed} templates={templates} planning={busy || !!brief} blocked={busy}
      question={question ? question.text : undefined}
      questionOptions={question ? question.options : undefined} onReply={reply}
      onPlan={(goal, version, route) => {
        setReplies({});
        void start(businessId, goal, projectId, version, route);
      }}
      stream={<>
        {busy && <p role="status" className="text-caption text-fg-muted">
          {phase === "asking" ? "Team Lead is preparing questions…" : phase === "planning" ? "Building the plan…" : "Loading the brief…"}
        </p>}
        {error && !missingAgent && <p role="alert" className="text-caption text-danger-fg">{error}{" "}
          {record?.errorCode?.startsWith("provider_") &&
            <>{" "}<Link className="underline" href="/settings#models">Models &amp; Providers</Link></>}
        </p>}
        {brief && (question || brief.status === "brief_ready") && <section className="space-y-3 rounded-control border border-line bg-surface-sunken p-3">
          {brief.questions.map((item) => (item === question || replies[item.id]) && <div key={item.id}>
            <p className="text-caption font-semibold">Team Lead</p>
            <p className="text-body-sm">{item.text}</p>
            {replies[item.id] && <p className="break-words text-caption text-fg-muted">You · {replies[item.id]}</p>}
          </div>)}
          {brief.status === "brief_ready" && <>
            <h3 className="text-body-sm font-semibold">Brief for review</h3>
            <BriefSummary brief={brief} />
            {!missingAgent && <Button type="button" disabled={busy} onClick={() => void plan(businessId, brief.id)}>
              {projectId ? "Build next plan" : "Build plan & project"}
            </Button>}
          </>}
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={restart}>Discard draft</Button>
        </section>}
        {missingAgent && brief && <AgentOnboardingCard key={brief.id} businessId={businessId}
          goal={brief.goal} onContinue={() => void plan(businessId, brief.id)} />}
        {phase === "done" && <p className="text-caption text-fg-muted">Planned — server confirmed.</p>}
        {phase === "done" && brief?.summary && <details className="rounded-control border border-line p-3">
          <summary className="cursor-pointer text-caption font-semibold">Reviewed brief</summary>
          <div className="mt-3"><BriefSummary brief={brief} /></div>
        </details>}
        {currentProject && <ProjectInConversation key={currentProject} businessId={businessId} projectId={currentProject} />}
        {phase === "done" && projectId && <Button type="button" variant="ghost" size="sm" onClick={restart}>Prepare another brief</Button>}
      </>} />
  </>;
}
