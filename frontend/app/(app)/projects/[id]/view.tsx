"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import { CheckCircle2, Circle, Loader2, Lock } from "lucide-react";
import { Avatar, Badge, ProgressBar, TaskStatusBadge } from "@/components/system/badges";
import { Card, GhostLink, LiveBadge, PageHeader, PrimaryButton } from "@/components/system/ui";
import { EngineControls } from "@/components/system/EngineControls";
import { ProjectWorkflowPanel, useProjectWorkflow } from "@/components/system/PlanDriver";
import { ProjectEditButton } from "@/components/system/ProjectEdit";
import { Button } from "@/components/system/controls";
import { useLiveWrites } from "@/lib/store/writes";
import { ProjectReadiness } from "@/components/system/ProjectReadiness";
import { TaskRunButton } from "@/components/system/TaskRun";
import { UsagePanel } from "@/components/system/UsagePanel";
import { useSession } from "@/lib/store/auth";
import { isLiveContext, useLiveAgents, useLiveApprovals, useLiveProject, useLiveTasks } from "@/lib/store/live";
import { useAgents, useApprovals, useBrain, useProjects } from "@/lib/store/app";
import { PROJECT_STATUS_BADGE_TONE, projectStatusView } from "@/lib/project-status";
import { cn } from "@/lib/cn";
import type { Agent, Approval, Project, Task } from "@/lib/domain/types";

const tabs = ["Overview", "Tasks", "Team", "Research", "Finance", "Brand", "Website", "Marketing", "CRM", "Docs"] as const;
const EMPTY_AGENTS: Agent[] = [];

function ProjectLayout({
  project,
  projectTasks,
  agents,
  approvals,
  badge,
  engineSlot,
  renderTaskAction,
  projectEditSlot,
  reportSlot,
  managed = false,
}: {
  project: Project;
  projectTasks: Task[];
  agents: Agent[];
  approvals: Approval[];
  badge?: ReactNode;
  engineSlot: ReactNode;
  renderTaskAction?: (task: Task) => ReactNode;
  /** LIVE-only slot (project edit). DEMO callers omit it. */
  projectEditSlot?: ReactNode;
  reportSlot?: ReactNode;
  managed?: boolean;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Overview");
  const agentOf = (agentId: string) => agents.find((a) => a.id === agentId);
  const taskTitle = (taskId: string) => projectTasks.find((t) => t.id === taskId)?.title ?? taskId;
  const status = projectStatusView(project.status);
  const completed = useMemo(
    () => new Set(projectTasks.filter((task) => task.status === "completed").map((task) => task.id)),
    [projectTasks],
  );
  const progress = managed && projectTasks.length > 0
    ? Math.round(100 * completed.size / projectTasks.length)
    : project.progress;

  return (
    <>
      <p className="text-[12px] text-ink-400">
        <span className="hover:underline">Projects</span> › {project.title}
      </p>
      <PageHeader
        title={project.title}
        sub={`Due ${project.deadline} · AI $${project.aiSpent.toFixed(1)} / $${project.aiBudget}`}
        badge={badge}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {engineSlot}
            {projectEditSlot}
            <span data-testid="project-status">
              <Badge tone={PROJECT_STATUS_BADGE_TONE[status.tone]}>{status.label}</Badge>
            </span>
          </div>
        }
      />

      {reportSlot}
      <div className="flex gap-1 overflow-x-auto border-b border-mist-200 dark:border-white/10">
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              "whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-medium transition-colors",
              tab === t
                ? "border-brand-500 text-brand-600 dark:text-sky-300"
                : "border-transparent text-ink-500 hover:text-ink-950 dark:text-slate-400",
            )}
          >
            {t}
          </button>
        ))}
      </div>

      {(tab === "Overview" || tab === "Tasks") && (
        <div className="grid gap-3 xl:grid-cols-[280px_1fr_260px]">
          <Card className="h-fit p-4">
            <h3 className="text-[13px] font-bold">Project goal</h3>
            <p className="mt-1 text-[12.5px] leading-5 text-ink-700 dark:text-slate-300">{project.goal}</p>
            <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
              <div className="rounded-xl bg-mist-50 p-2.5 dark:bg-white/5">
                <p className="text-ink-400">Budget</p>
                <p className="font-bold tabular-nums">${project.budget.toLocaleString("en-US")}</p>
              </div>
              <div className="rounded-xl bg-mist-50 p-2.5 dark:bg-white/5">
                <p className="text-ink-400">Deadline</p>
                <p className="font-bold">{project.deadline || "Not set"}</p>
              </div>
            </div>
            <h3 className="mb-1.5 mt-4 text-[13px] font-bold">Key milestones</h3>
            <div className="flex flex-col gap-1.5">
              {project.milestones.map((m) => (
                <p key={m.label} className="flex items-center gap-2 text-[12.5px]">
                  {m.done ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                  ) : (
                    <Circle className="h-4 w-4 shrink-0 text-ink-400" />
                  )}
                  <span className={m.done ? "" : "text-ink-500"}>{m.label}</span>
                </p>
              ))}
            </div>
          </Card>

          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[13px] font-bold">Task graph</h3>
              <span className="text-[12px] tabular-nums text-ink-400">{progress}%</span>
            </div>
            <ProgressBar value={progress} className="mb-3 motion-reduce:[&_*]:transition-none" />
            <div className="grid gap-2 sm:grid-cols-2">
              {projectTasks.map((t) => {
                const a = agentOf(t.ownerAgentId);
                const blocked = t.status !== "completed" && t.dependsOn.some((dep) => !completed.has(dep));
                return (
                  <div key={t.id} className="rounded-2xl border border-mist-200 p-3 dark:border-white/10">
                    <div className="flex items-start justify-between gap-2">
                      <p className="flex items-center gap-1.5 text-[13px] font-semibold">
                        {t.status === "working" && <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-500 motion-reduce:animate-none" />}
                        {blocked && t.status !== "working" && <Lock className="h-3.5 w-3.5 text-amber-500" />}
                        {t.title}
                      </p>
                      <TaskStatusBadge status={t.status} />
                    </div>
                    {t.status === "working" && <ProgressBar value={t.progress} className="mt-2" />}
                    <p className="mt-1.5 line-clamp-2 text-[12px] text-ink-500">{t.summary}</p>
                    {t.dependsOn.length > 0 && (
                      <p className="mt-1 text-[11.5px] text-ink-400">
                        After: {t.dependsOn.map(taskTitle).join(", ")}
                      </p>
                    )}
                    {t.approvalGateId && (
                      <p className="mt-0.5 text-[11.5px] font-medium text-orange-600 dark:text-orange-300">
                        Gate: {approvals.find((a) => a.id === t.approvalGateId)?.title ?? t.approvalGateId} @ {t.gateAt ?? 100}%
                      </p>
                    )}
                    <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-ink-400">
                      {a && <Avatar name={a.name} hue={a.avatarHue} size={18} />}
                      <span>{a?.role ?? t.ownerAgentId}</span>
                      <span className="ml-auto tabular-nums">${t.costAccrued.toFixed(2)}</span>
                    </div>
                    {renderTaskAction?.(t)}
                  </div>
                );
              })}
            </div>
          </Card>

          <Card className="h-fit p-4">
            <h3 className="mb-2 text-[13px] font-bold">Project team</h3>
            <div className="flex flex-col gap-2">
              {project.teamIds.map((aid) => {
                const a = agentOf(aid);
                if (!a) return null;
                return (
                  <div key={aid} className="flex items-center gap-2">
                    <Avatar name={a.name} hue={a.avatarHue} size={26} />
                    <div className="min-w-0">
                      <p className="truncate text-[12.5px] font-semibold">{a.role}</p>
                      <p className="truncate text-[11px] text-ink-400">{a.currentTask}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      {tab !== "Overview" && tab !== "Tasks" && (
        <Card className="p-8 text-center">
          <p className="text-[14px] font-semibold">{tab} — connected to this project</p>
          <p className="mx-auto mt-1 max-w-md text-[13px] text-ink-500">
            Deep {tab.toLowerCase()} tooling is deferred. In this build the project graph, team and
            approvals carry the end-to-end demo; full {tab.toLowerCase()} modules land after the core loop is stable.
          </p>
        </Card>
      )}
    </>
  );
}

function DemoProjectDetail({ id }: { id: string }) {
  const { projects, tasks, activeProjectId } = useProjects();
  const report = useBrain((s) => s.entries.find((entry) => entry.id === `brain_${id}_final`));
  const agents = useAgents((s) => s.agents);
  const approvals = useApprovals((s) => s.approvals);
  const project = useMemo(() => projects.find((p) => p.id === id), [projects, id]);
  const projectTasks = useMemo(
    () => (project ? tasks.filter((t) => t.projectId === project.id) : []),
    [tasks, project],
  );

  // No silent fallback to projects[0]: an unknown id must not present a
  // different project under the requested one's URL.
  if (!project) {
    return (
      <>
        <PageHeader title="Project" sub="Demo projects" />
        <Card className="p-8 text-center">
          <p className="text-[14px] font-semibold">Project not found</p>
          <p className="mx-auto mt-1 max-w-md text-[13px] text-ink-500">
            No demo project has this id. Nothing is shown in its place.
          </p>
          <div className="mt-3 flex justify-center">
            <GhostLink href="/projects">Back to projects</GhostLink>
          </div>
        </Card>
      </>
    );
  }

  const milestones = project.milestones.map((milestone) => ({
    ...milestone,
    done: milestone.done || projectTasks.some((task) =>
      task.status === "completed" && task.title.toLowerCase() === milestone.label.toLowerCase()
    ),
  }));

  return (
    <ProjectLayout
      project={{ ...project, milestones }}
      projectTasks={projectTasks}
      agents={agents}
      approvals={approvals}
      badge={<Badge tone="neutral">Simulated</Badge>}
      engineSlot={<>
        <EngineControls scope={{ businessId: project.businessId, projectId: project.id }} compact />
        {activeProjectId === project.id && <GhostLink href="/office">View AI Office</GhostLink>}
      </>}
      reportSlot={project.status === "completed" && report && (
        <Card className="space-y-2 p-4">
          <h2 className="text-heading-sm font-semibold">Final report · Demo</h2>
          <p className="whitespace-pre-wrap break-words text-body-sm text-fg-muted">{report.body}</p>
          <GhostLink href="/brain">View saved knowledge</GhostLink>
        </Card>
      )}
    />
  );
}

function LiveProjectDetail({ businessId, projectId }: { businessId: string; projectId: string }) {
  const { status, project, notFound, error, load, reset } = useLiveProject();
  const tasksSlice = useLiveTasks();
  const agents = useLiveAgents((s) => s.businessId === businessId ? s.agents : EMPTY_AGENTS);
  const ensureAgents = useLiveAgents((s) => s.ensure);
  const resetAgents = useLiveAgents((s) => s.reset);
  const approvalBusiness = useLiveApprovals((s) => s.businessId);
  const allApprovals = useLiveApprovals((s) => s.approvals);
  const approvals = useMemo(() => approvalBusiness === businessId
    ? allApprovals.filter((item) => item.projectId === projectId) : [],
  [allApprovals, approvalBusiness, businessId, projectId]);
  const projectTasks = tasksSlice.key === `${businessId}/${projectId}` ? tasksSlice.tasks : [];
  const enabled = status === "ready" && project?.businessId === businessId && project.id === projectId;
  const execution = useProjectWorkflow(businessId, projectId, enabled);
  const archiveWrite = useLiveWrites((s) => s.projects[`${businessId}/${projectId}`]);
  const patchProject = useLiveWrites((s) => s.patchProject);

  useEffect(() => {
    void load(businessId, projectId);
    void tasksSlice.load(businessId, projectId);
    void ensureAgents(businessId);
    void useLiveApprovals.getState().load(businessId);
    return () => {
      reset();
      tasksSlice.reset();
      resetAgents();
      useLiveApprovals.getState().reset();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, projectId]);

  if (status === "loading" || status === "idle" || (project && (
    project.businessId !== businessId || project.id !== projectId
  ))) {
    return (
      <>
        <PageHeader title="Project" sub="Loading from server…" badge={<LiveBadge />} />
        <Card className="p-8 text-center text-[13px] text-ink-400">
          <p role="status">Loading project…</p>
        </Card>
      </>
    );
  }

  if (status === "error" || !project) {
    return (
      <>
        <PageHeader title="Project" sub="Live server data" badge={<LiveBadge />} />
        <Card className="p-8 text-center">
          <div role={notFound ? undefined : "alert"}>
            <p className="text-[14px] font-semibold">
              {notFound ? "Project not found" : "Couldn't load project"}
            </p>
            <p className="mx-auto mt-1 max-w-md text-[13px] text-ink-500">
              {notFound
                ? "This project doesn't exist in your business or isn't available to you."
                : error}
            </p>
          </div>
          {!notFound && (
            <div className="mt-3 flex justify-center">
              <PrimaryButton
                className="justify-center"
                onClick={() => {
                  void load(businessId, projectId);
                  void tasksSlice.load(businessId, projectId);
                }}
              >
                Retry
              </PrimaryButton>
            </div>
          )}
        </Card>
      </>
    );
  }

  return (
    <>
    <ProjectLayout
      project={project}
      projectTasks={projectTasks}
      agents={agents}
      approvals={approvals}
      managed={execution.run.run?.schedulingMode === "managed"}
      badge={<LiveBadge />}
      projectEditSlot={<div className="flex flex-wrap gap-2">
        {execution.workflow?.finalization && !project.archived &&
          <GhostLink href={`/projects/new?project=${encodeURIComponent(project.id)}`}>Continue in Ask Fluxus</GhostLink>}
        {!execution.workflow?.finalization && !project.archived &&
          <GhostLink href={`/projects/new?project=${encodeURIComponent(project.id)}`}>Ask Fluxus about this project</GhostLink>}
        {project.archived && <Badge tone="neutral">Archived</Badge>}
        {execution.workflow?.canArchive && <Button type="button" size="sm" variant="outline"
          loading={archiveWrite?.phase === "saving"}
          onClick={() => void patchProject(businessId, projectId, { archived: !project.archived })}>
          {project.archived ? "Restore project" : "Archive project"}
        </Button>}
        {archiveWrite?.phase === "error" && <p role="alert" className="text-caption text-danger-fg">{archiveWrite.message}</p>}
        <ProjectEditButton businessId={businessId} project={project} />
      </div>}
      engineSlot={
        <ProjectWorkflowPanel businessId={businessId} projectId={project.id}
          execution={execution} tasks={projectTasks} approvals={approvals} agents={agents} />
      }
      renderTaskAction={execution.run.mode === "manual" && !execution.run.error
        && !execution.workflow?.finalization ? (t) => (
        <TaskRunButton businessId={businessId} projectId={project.id} taskId={t.id} />
      ) : undefined}
    />
    <div className="mt-3">
      <ProjectReadiness businessId={businessId} project={project} agents={agents} approvals={approvals} />
      <UsagePanel businessId={businessId} projectId={project.id} />
    </div>
    </>
  );
}

export function ProjectDetail() {
  const params = useParams<{ id: string }>();
  const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { status, currentBusinessId } = useSession();
  if (isLiveContext(status, currentBusinessId)) {
    return (
      <LiveProjectDetail
        key={`${currentBusinessId}/${rawId}`}
        businessId={currentBusinessId}
        projectId={rawId}
      />
    );
  }
  return <DemoProjectDetail id={rawId} />;
}
