"use client";

import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { useUI } from "@/lib/store/app";
import {
  useActivity,
  useAgents,
  useApprovals,
  useBusiness,
  useProjects,
} from "@/lib/store/app";
import { useSession } from "@/lib/store/auth";
import { isLiveContext } from "@/lib/store/live";
import {
  useLiveActivity,
  useLiveAgentsList,
  useLiveApprovals,
  useLiveBusiness,
  useLiveProjects,
  useLiveTasks,
  useLiveUsage,
} from "@/lib/store/live";
import { AgentWorkflow } from "@/components/dashboard/AgentWorkflow";
import { DashboardHero } from "@/components/dashboard/DashboardHero";
import {
  CommandPanel,
  DepartmentsPanel,
  HealthPanel,
  OperationsPanel,
  QuickActions,
  RecentActivity,
  SystemOverview,
} from "@/components/dashboard/panels";
import { Card, LiveBadge, PageHeader, PrimaryButton, Skeleton } from "@/components/system/ui";
import { WorkspaceSetup } from "@/components/system/WorkspaceSetup";
import { LiveSyncStatus } from "@/components/system/LiveSyncStatus";
import { combineRefreshReports, hasActiveWork } from "@/lib/live/live-refresh";
import { useLiveRefresh } from "@/lib/live/use-live-refresh";

type DashboardSections = Record<
  "hero" | "overview" | "operations" | "departments" | "assistant" | "health" | "quick" | "activity" | "workflow",
  ReactNode
>;

function DashboardLayout({
  hero,
  overview,
  operations,
  departments,
  assistant,
  health,
  quick,
  activity,
  workflow,
  reveal = false,
}: DashboardSections & { reveal?: boolean }) {
  return (
    <div className={reveal ? "dashboard-layout dashboard-reveal" : "dashboard-layout"}>
      <div className="dashboard-main">
        {hero}
        {overview}
        <div className="dashboard-operations">
          {operations}
          {departments}
        </div>
        {quick}
      </div>
      <aside aria-label="Workspace tools" className="dashboard-rail">
        {assistant}
        {health}
        {activity}
      </aside>
      <div id="agent-workflow" className="min-w-0 scroll-mt-4">
        {workflow}
      </div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label="Loading dashboard">
      <div className="dashboard-skeleton-grid">
        <Card className="dashboard-hero-skeleton p-6">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-6 h-12 w-2/3" />
          <Skeleton className="mt-3 h-5 w-1/2" />
          <Skeleton className="mt-3 h-3 w-3/4" />
          <div className="mt-6 flex gap-2">
            <Skeleton className="h-11 w-36 rounded-control" />
            <Skeleton className="h-11 w-32 rounded-control" />
          </div>
        </Card>
        <div className="flex flex-col gap-3">
          <Card className="p-4">
            <Skeleton className="h-8 w-44" />
            <Skeleton className="mt-4 h-4 w-40" />
            <Skeleton className="mt-3 h-10 w-full rounded-control" />
            <Skeleton className="mt-2 h-9 w-full rounded-control" />
          </Card>
          <Card className="p-4">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-3 h-3 w-full" />
            <Skeleton className="mt-2 h-3 w-full" />
          </Card>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="p-4">
            <Skeleton className="h-8 w-8 rounded-control" />
            <Skeleton className="mt-3 h-7 w-1/3" />
            <Skeleton className="mt-2 h-3 w-2/3" />
          </Card>
        ))}
      </div>
      <Card className="p-4">
        <Skeleton className="h-5 w-40" />
        <div className="mt-4 flex gap-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-40 flex-1 rounded-card" />
          ))}
        </div>
      </Card>
    </div>
  );
}

function DemoHomePage() {
  const business = useBusiness((s) => s.business);
  const agents = useAgents((s) => s.agents);
  const projects = useProjects((s) => s.projects);
  const tasks = useProjects((s) => s.tasks);
  const activeProjectId = useProjects((s) => s.activeProjectId);
  const approvals = useApprovals((s) => s.approvals);
  const events = useActivity((s) => s.events);
  const setCommandOpen = useUI((s) => s.setCommandOpen);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? projects[0] ?? null;
  const pending = approvals.filter((approval) => approval.status === "pending");
  const openTasks = tasks.filter((task) =>
    ["working", "waiting_dependency", "waiting_assets", "waiting_approval"].includes(task.status),
  );

  const spend = activeProject
    ? {
        amount: activeProject.aiSpent,
        budget: activeProject.aiBudget,
        note: `of $${activeProject.aiBudget.toFixed(2)} project budget`,
      }
    : null;

  return (
    <>
      <DashboardLayout
        hero={<DashboardHero key={business.id} business={business} agents={agents}
          mode="demo" project={activeProject} />}
        overview={
          <SystemOverview
            agents={agents}
            tasks={tasks}
            approvals={approvals}
            spend={spend}
          />
        }
        operations={
          <OperationsPanel
            mode="demo"
            tasks={tasks}
            agents={agents}
            approvals={approvals}
            projects={projects}
          />
        }
        departments={<DepartmentsPanel agents={agents} />}
        assistant={<CommandPanel mode="demo" onOpen={() => setCommandOpen(true)} />}
        health={
          <HealthPanel
            mode="demo"
            pendingApprovals={pending.length}
            activeTasks={openTasks.length}
            totalTasks={tasks.length}
            healthScore={business.healthScore}
            lastActivity={events[0]?.at}
          />
        }
        quick={<QuickActions />}
        activity={<RecentActivity events={events} />}
        workflow={
          <AgentWorkflow
            mode="demo"
            project={activeProject}
            tasks={tasks}
            agents={agents}
            approvals={approvals}
          />
        }
      />
    </>
  );
}

function LiveDashboard({ businessId }: { businessId: string }) {
  const business = useLiveBusiness((s) => s.business);
  const businessStatus = useLiveBusiness((s) => s.status);
  const businessError = useLiveBusiness((s) => s.error);
  const projects = useLiveProjects((s) => s.projects);
  const projectsStatus = useLiveProjects((s) => s.status);
  const tasks = useLiveTasks((s) => s.tasks);
  const taskLoadStatus = useLiveTasks((s) => s.status);
  const tasksStatus = projectsStatus === "error" ? "error" : taskLoadStatus;
  const tasksError = useLiveTasks((s) => s.error);
  const agents = useLiveAgentsList((s) => s.agents);
  const agentsStatus = useLiveAgentsList((s) => s.status);
  const agentsError = useLiveAgentsList((s) => s.error);
  const approvals = useLiveApprovals((s) => s.approvals);
  const approvalsStatus = useLiveApprovals((s) => s.status);
  const events = useLiveActivity((s) => s.events);
  const activityStatus = useLiveActivity((s) => s.status);
  const activityError = useLiveActivity((s) => s.error);
  const spendStatus = useLiveUsage((s) => s.status);
  const spendSummary = useLiveUsage((s) => s.summary);
  const setCommandOpen = useUI((s) => s.setCommandOpen);

  // One poller for the dashboard: the workflow rows (tasks, agents, approvals)
  // on the fast cadence and the heavier collections every Nth tick. Ids are
  // memoised so the refresh callbacks stay stable while data re-renders.
  const projectIds = useMemo(() => projects.map((project) => project.id), [projects]);
  const refreshFast = useCallback(
    () =>
      Promise.all([
        useLiveTasks.getState().refreshAll(businessId, projectIds),
        useLiveAgentsList.getState().refresh(businessId),
        useLiveApprovals.getState().refresh(businessId),
      ]).then(combineRefreshReports),
    [businessId, projectIds],
  );
  const refreshSlow = useCallback(
    () =>
      Promise.all([
        useLiveProjects.getState().refresh(businessId),
        useLiveBusiness.getState().refresh(businessId),
        useLiveActivity.getState().refresh({ businessId }),
        useLiveUsage.getState().refresh({ businessId }),
      ]).then(combineRefreshReports),
    [businessId],
  );
  const sync = useLiveRefresh(Boolean(business), hasActiveWork(tasks, agents), {
    fast: refreshFast,
    slow: refreshSlow,
  });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.all([
        useLiveBusiness.getState().load(businessId),
        useLiveProjects.getState().load(businessId),
        useLiveAgentsList.getState().load(businessId),
        useLiveApprovals.getState().load(businessId),
        useLiveActivity.getState().load({ businessId }),
        useLiveUsage.getState().load({ businessId }),
      ]);
      if (cancelled) return;
      const loaded = useLiveProjects.getState();
      if (loaded.status === "ready" && loaded.businessId === businessId) {
        // An empty list still settles the task store without an API request.
        await useLiveTasks.getState().loadAll(businessId, loaded.projects.map((project) => project.id));
      }
    })();
    return () => {
      cancelled = true;
      useLiveBusiness.getState().reset();
      useLiveProjects.getState().reset();
      useLiveAgentsList.getState().reset();
      useLiveApprovals.getState().reset();
      useLiveActivity.getState().reset();
      useLiveUsage.getState().reset();
      useLiveTasks.getState().reset();
    };
  }, [businessId]);

  if (businessStatus === "error") {
    return (
      <>
        <PageHeader title="Workspace" badge={<LiveBadge />} sub="Server data for this business." />
        <Card className="p-8 text-center">
          <p className="text-body font-semibold text-fg">Couldn&apos;t load this business</p>
          <p className="mx-auto mt-1 max-w-md text-body-sm text-fg-muted">{businessError}</p>
          <div className="mt-3 flex justify-center">
            <PrimaryButton onClick={() => void useLiveBusiness.getState().load(businessId)}>
              Retry
            </PrimaryButton>
          </div>
        </Card>
      </>
    );
  }

  if (!business || business.id !== businessId) return <DashboardSkeleton />;

  const activeProject =
    projects.find((project) => project.status === "in_progress") ?? projects[0] ?? null;
  const pending = approvals.filter((approval) => approval.status === "pending");
  const openTasks = tasks.filter((task) =>
    ["working", "waiting_dependency", "waiting_assets", "waiting_approval"].includes(task.status),
  );
  const spendAmount = spendSummary.confirmedCost + spendSummary.estimatedCost;
  const spend =
    spendStatus === "ready"
      ? {
          amount: spendAmount,
          note: spendSummary.estimatedCost > 0 ? "Confirmed and estimated usage" : "Confirmed usage",
          unknownCount: spendSummary.unknownCount,
        }
      : null;

  const workflowSources = [projectsStatus, agentsStatus, approvalsStatus];
  if (activeProject) workflowSources.push(tasksStatus);
  // `businessStatus === "error"` is handled by the early return above, so it
  // is not part of this union (the narrowed type made the check dead code).
  const degraded =
    projectsStatus === "error" ||
    tasksStatus === "error" ||
    agentsStatus === "error" ||
    approvalsStatus === "error" ||
    activityStatus === "error" ||
    spendStatus === "error";
  return (
    <>
      <LiveSyncStatus {...sync} className="mb-1" />
      <DashboardLayout
        reveal
        hero={<DashboardHero key={business.id} business={business} agents={agents}
          mode="live" project={activeProject} agentsState={agentsStatus} />}
        overview={
          <SystemOverview
            agents={agents}
            tasks={tasks}
            approvals={approvals}
            spend={spend}
            agentsState={agentsStatus}
            tasksState={tasksStatus}
            approvalsState={approvalsStatus}
            spendState={spendStatus}
          />
        }
        operations={
          <OperationsPanel
            mode="live"
            tasks={tasks}
            agents={agents}
            approvals={approvals}
            projects={projects}
            state={tasksStatus === "error" || agentsStatus === "error" ? "error" : tasksStatus}
            error={tasksError ?? agentsError}
          />
        }
        departments={<DepartmentsPanel agents={agents} state={agentsStatus} />}
        assistant={<CommandPanel mode="live" degraded={degraded} onOpen={() => setCommandOpen(true)} />}
        health={
          <HealthPanel
            mode="live"
            pendingApprovals={pending.length}
            activeTasks={openTasks.length}
            totalTasks={tasks.length}
            healthScore={business.healthScore}
            lastActivity={events[0]?.at}
            degraded={degraded}
            tasksState={tasksStatus}
            approvalsState={approvalsStatus}
          />
        }
        quick={<div className="space-y-4">
          <WorkspaceSetup key={businessId} businessId={businessId}
            hasAgents={agentsStatus === "ready" ? agents.some((agent) => agent.hired) : null}
            hasProject={projectsStatus === "ready" ? projects.length > 0 : null} />
          <QuickActions />
        </div>}
        activity={<RecentActivity events={events} state={activityStatus} error={activityError} />}
        workflow={
          <AgentWorkflow
            mode="live"
            state={workflowSources.includes("error") ? "error" :
              workflowSources.every((status) => status === "ready") ? "ready" : "loading"}
            project={activeProject}
            tasks={tasks}
            agents={agents}
            approvals={approvals}
          />
        }
      />
    </>
  );
}

export default function HomePage() {
  const status = useSession((s) => s.status);
  const currentBusinessId = useSession((s) => s.currentBusinessId);
  if (isLiveContext(status, currentBusinessId)) {
    return <LiveDashboard businessId={currentBusinessId} />;
  }
  return <DemoHomePage />;
}
