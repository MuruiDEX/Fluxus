"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AgentProfileForm } from "@/components/system/AgentProfileForm";
import {
  Card,
  LiveBadge,
  PageHeader,
  PrimaryButton,
  PrimaryLink,
  Skeleton,
} from "@/components/system/ui";
import { OfficeFeed, useOfficeFeed } from "@/components/workflow/OfficeFeed";
import { WorkflowView } from "@/components/workflow/WorkflowView";
import { LiveSyncStatus } from "@/components/system/LiveSyncStatus";
import { ProjectRunActions, ProjectRunStatus } from "@/components/system/ProjectRun";
import { OfficeOperations } from "@/components/workflow/OfficeOperations";
import { Button, Select } from "@/components/system/controls";
import { combineRefreshReports, hasActiveWork } from "@/lib/live/live-refresh";
import { useLiveRefresh } from "@/lib/live/use-live-refresh";
import { useProjectRun } from "@/lib/live/use-project-run";
import {
  loadLiveOfficeTasksForProject,
  retryLiveOfficeApprovals,
  retryLiveOfficeProjects,
  retryLiveOfficeTasks,
} from "@/lib/live/live-office-actions";
import {
  buildLiveOfficeWorkflowModel,
  selectLiveOfficeProjectForBusiness,
} from "@/lib/live/office-workflow";
import {
  useLiveActivity,
  useLiveAgentsList,
  useLiveApprovals,
  useLiveProjects,
  useLiveTasks,
} from "@/lib/store/live";

function WorkflowLoading({ reasons }: { reasons: readonly string[] }) {
  return (
    <Card className="mt-4 p-5">
      <div role="status" aria-label="Loading AI office">
        <p className="text-[14px] font-semibold">Loading AI office…</p>
        <p className="mt-1 text-[12.5px] text-ink-500">
          {reasons.join(" ") || "Waiting for server data."}
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {[0, 1, 2, 3].map((entry) => (
            <Skeleton key={entry} className="h-16 w-full rounded-xl" />
          ))}
        </div>
      </div>
    </Card>
  );
}

function WorkflowUnavailable({
  reasons,
  onRetry,
  retryLabel,
}: {
  reasons: readonly string[];
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <Card className="mt-4 p-6">
      <div role="alert">
        <p className="text-[14px] font-semibold">AI office unavailable</p>
        <p className="mt-1 max-w-xl text-[12.5px] text-ink-500">
          {reasons.join(" ") || "The server could not supply the workflow."}
        </p>
        {onRetry && retryLabel && (
          <div className="mt-3">
            <PrimaryButton onClick={onRetry}>{retryLabel}</PrimaryButton>
          </div>
        )}
      </div>
    </Card>
  );
}

function NoProject() {
  return (
    <Card className="mt-4 p-6">
      <p className="text-[14px] font-semibold">No project available</p>
      <p className="mt-1 max-w-xl text-[12.5px] text-ink-500">
        Create a project to see the goal, team lead, task lanes, approvals and
        review readiness.
      </p>
      <div className="mt-3">
        <PrimaryLink href="/projects">Open projects</PrimaryLink>
      </div>
    </Card>
  );
}

export function LiveOffice({ businessId }: { businessId: string }) {
  const agents = useLiveAgentsList((s) => s.agents);
  const agentsStatus = useLiveAgentsList((s) => s.status);
  const agentsBusinessId = useLiveAgentsList((s) => s.businessId);
  const agentsError = useLiveAgentsList((s) => s.error);

  const projects = useLiveProjects((s) => s.projects);
  const projectsStatus = useLiveProjects((s) => s.status);
  const projectsBusinessId = useLiveProjects((s) => s.businessId);
  const projectsError = useLiveProjects((s) => s.error);

  const approvals = useLiveApprovals((s) => s.approvals);
  const approvalsStatus = useLiveApprovals((s) => s.status);
  const approvalsBusinessId = useLiveApprovals((s) => s.businessId);
  const approvalsError = useLiveApprovals((s) => s.error);

  const tasks = useLiveTasks((s) => s.tasks);
  const tasksStatus = useLiveTasks((s) => s.status);
  const tasksKey = useLiveTasks((s) => s.key);
  const tasksError = useLiveTasks((s) => s.error);

  useEffect(() => {
    void useLiveAgentsList.getState().load(businessId);
    void useLiveProjects.getState().load(businessId);
    void useLiveApprovals.getState().load(businessId);
    return () => {
      useLiveAgentsList.getState().reset();
      useLiveProjects.getState().reset();
      useLiveTasks.getState().reset();
      useLiveApprovals.getState().reset();
      useLiveActivity.getState().reset();
    };
  }, [businessId]);

  const [requestedProjectId, setRequestedProjectId] = useState<string | null>(null);
  const projectsInScope = projectsStatus === "ready" && projectsBusinessId === businessId;
  const selectedProject = (projectsInScope ? projects.find(({ id }) => id === requestedProjectId) : null)
    ?? selectLiveOfficeProjectForBusiness(
    {
      status: projectsStatus,
      businessId: projectsBusinessId,
      projects,
    },
    businessId,
  );
  const selectedProjectId = selectedProject?.id ?? null;
  const {feed, refresh: refreshFeed} = useOfficeFeed(businessId, selectedProjectId);
  const execution = useProjectRun(businessId, selectedProjectId);
  const refreshRun = execution.refresh;
  const expectedTaskKey =
    selectedProjectId === null ? null : `${businessId}/${selectedProjectId}`;
  const tasksKeyMatches =
    expectedTaskKey !== null && tasksKey === expectedTaskKey;

  useEffect(() => {
    void loadLiveOfficeTasksForProject(
      businessId,
      selectedProjectId,
      projectsBusinessId,
    );
    if (selectedProjectId !== null && projectsBusinessId === businessId) {
      void useLiveActivity.getState().load({ businessId, projectId: selectedProjectId });
    }
  }, [businessId, projectsBusinessId, selectedProjectId]);

  useEffect(() => {
    if (selectedProjectId === null || document.hidden) return;
    void refreshRun();
  }, [refreshRun, selectedProjectId]);

  // The office is the screen where agent states move, so tasks, agents and
  // approvals are re-read on the fast cadence; projects and activity ride the
  // slow one. Refreshes are in-place, so an update never blanks the workflow.
  const refreshFast = useCallback(
    () => {
      void refreshFeed();
      return Promise.all([
        selectedProjectId === null
          ? Promise.resolve({ outcome: "skipped" as const })
          : useLiveTasks.getState().refresh(businessId, selectedProjectId),
        useLiveAgentsList.getState().refresh(businessId),
        useLiveApprovals.getState().refresh(businessId),
        refreshRun(),
      ]).then(combineRefreshReports);
    },
    [businessId, selectedProjectId, refreshRun, refreshFeed],
  );
  const refreshSlow = useCallback(
    () =>
      Promise.all([
        useLiveProjects.getState().refresh(businessId),
        selectedProjectId === null
          ? Promise.resolve({ outcome: "skipped" as const })
          : useLiveActivity.getState().refresh({ businessId, projectId: selectedProjectId }),
      ]).then(combineRefreshReports),
    [businessId, selectedProjectId],
  );
  const run = execution.mode === "server" ? execution.run : null;
  const active = run?.state === "running" || run?.state === "waiting_approval" || !!run?.activeTaskId;
  const sync = useLiveRefresh(true, active || (!run && hasActiveWork(tasks, agents)), {
    fast: refreshFast,
    slow: refreshSlow,
  });

  const taskSourceStatus = tasksKeyMatches ? tasksStatus : "loading";
  const taskSourceError = tasksKeyMatches ? tasksError : null;

  const result = useMemo(() => buildLiveOfficeWorkflowModel({
    businessId,
    selectedProjectId,
    projects: {
      status: projectsStatus,
      businessId: projectsBusinessId,
      projects,
      error: projectsError,
    },
    tasks: {
      status: taskSourceStatus,
      businessId,
      scope:
        selectedProjectId === null
          ? null
          : { kind: "project", projectId: selectedProjectId },
      tasks: tasksKeyMatches ? tasks : [],
      error: taskSourceError,
    },
    agents: {
      status: agentsStatus,
      businessId: agentsBusinessId,
      agents,
      error: agentsError,
    },
    approvals: {
      status: approvalsStatus,
      businessId: approvalsBusinessId,
      approvals,
      error: approvalsError,
    },
    // The Activity tab owns its subscription. The workflow only needs the
    // project provenance, so activity changes never rebuild the graph.
    activityScope: "project",
    activity: { status: "ready", businessId, projectId: selectedProjectId, events: [], error: null },
  }), [
    businessId, selectedProjectId, projects, projectsStatus, projectsBusinessId, projectsError,
    tasks, tasksKeyMatches, taskSourceStatus, taskSourceError,
    agents, agentsStatus, agentsBusinessId, agentsError,
    approvals, approvalsStatus, approvalsBusinessId, approvalsError,
  ]);

  const agentsBelongToBusiness = agentsBusinessId === businessId;
  const hiredAgents = agentsBelongToBusiness ? agents.filter((agent) => agent.hired) : [];
  const agentsReady = agentsBelongToBusiness && agentsStatus === "ready";
  const agentsFailed = agentsBelongToBusiness && agentsStatus === "error";
  const projectsFailed = projectsStatus === "error";
  const tasksFailed = tasksKeyMatches && tasksStatus === "error";

  return (
    <>
      <PageHeader
        title="AI Office"
        badge={<LiveBadge />}
        sub={
          agentsReady
            ? `${hiredAgents.length} AI employee${hiredAgents.length === 1 ? "" : "s"}`
            : agentsFailed
              ? "AI team unavailable"
              : "Loading AI team…"
        }
        actions={projectsInScope && projects.length > 1 && (
          <div className="flex items-center gap-2 text-caption text-fg-muted">
            <label htmlFor="office-project-select">Project</label>
            <Select id="office-project-select" value={selectedProjectId ?? ""} onChange={(event) => setRequestedProjectId(event.target.value)}
              className="w-auto max-w-52">
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </Select>
          </div>
        )}
      />

      <Card className="mb-3 space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-heading-sm font-semibold">Business team</h2>
          <Link href="/agents" className="text-caption font-semibold text-brand underline">Manage agents</Link>
        </div>
        {agentsReady && (agents.length ? <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {agents.map((agent) => <li key={agent.id} className="min-w-0">
            <Link href={`/agents/${encodeURIComponent(agent.id)}`}
              className="block rounded-control border border-line bg-surface-sunken p-2.5">
              <span className="break-words text-body-sm font-semibold">{agent.name}</span>
              <span className="block break-words text-caption text-fg-muted">
                {agent.role} · {agent.hired ? "Enabled" : "Disabled"}
              </span>
            </Link>
          </li>)}
        </ul> : <p className="text-caption text-fg-muted">Create an agent before assigning work to the team.</p>)}
        <AgentProfileForm key={businessId} businessId={businessId}
          onCreated={() => void useLiveAgentsList.getState().load(businessId)} />
        <Link href="/marketplace" className="text-caption text-brand underline">Hire from Marketplace</Link>
      </Card>

      <LiveSyncStatus {...sync} className="mt-1" />

      {approvalsStatus === "error" && (
        <Card className="mt-4 border-amber-200 bg-amber-50 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-bold text-amber-800 dark:text-amber-200">
                Approvals unavailable
              </p>
              <p className="mt-0.5 text-[12.5px] text-amber-700 dark:text-amber-200/80">
                {approvalsError ??
                  "Approval data could not be loaded; gates cannot be confirmed."}{" "}
                Previously loaded approval records are not used and all gates
                remain unverified.
              </p>
            </div>
            <PrimaryButton
              onClick={() => void retryLiveOfficeApprovals(businessId)}
            >
              Retry approvals
            </PrimaryButton>
          </div>
        </Card>
      )}

      {result.status === "loading" && (
        <WorkflowLoading reasons={result.reasons} />
      )}

      {result.status === "unavailable" && (
        <WorkflowUnavailable
          reasons={result.reasons}
          onRetry={
            projectsFailed
              ? () => void retryLiveOfficeProjects(businessId)
              : tasksFailed && selectedProjectId !== null
                ? () =>
                    void retryLiveOfficeTasks(businessId, selectedProjectId)
                : undefined
          }
          retryLabel={
            projectsFailed
              ? "Retry projects"
              : tasksFailed
                ? "Retry tasks"
                : undefined
          }
        />
      )}

      {result.status === "no_project" && <NoProject />}

      {result.status === "ready" && (
        <OfficeFeed.Provider value={feed}><WorkflowView key={expectedTaskKey} model={result.model}
          activeAttempts={run?.schedulingMode === "managed" && !execution.error ? run.activeAttempts : undefined}
          operations={<OfficeOperations model={result.model} businessId={businessId} />}
          runStatus={
            <Card className="flux-panel space-y-2 p-4">
              <h2 className="text-heading-sm font-semibold text-fg">Project run</h2>
              {run ? (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <ProjectRunStatus run={run} tasks={tasksKeyMatches ? tasks : []}
                    approvals={approvalsStatus === "ready" && approvalsBusinessId === businessId ? approvals : []}
                    agents={agentsReady ? agents : []} stale={!!execution.error || !!sync.error} />
                  <div className="min-w-0 space-y-2">
                    <ProjectRunActions run={run} pending={execution.pending} disabled={!!execution.error}
                      commandError={execution.commandError} issue={(command) => {
                        void execution.issue(command).then(() => {
                          if (selectedProjectId !== null) {
                            return useLiveActivity.getState().refresh({ businessId, projectId: selectedProjectId });
                          }
                        });
                      }} />
                  </div>
                </div>
              ) : !execution.error && (
                <p className="text-caption text-fg-muted" role="status">
                  {execution.legacyRoute ? "This server uses manual execution on the project page." : "Loading run state…"}
                </p>
              )}
              {execution.error && (
                <div className="flex flex-wrap items-center gap-2 text-caption text-warning-fg" role="status">
                  {execution.error}
                  <Button size="sm" variant="outline" onClick={() => void refreshRun()}>Refresh run</Button>
                </div>
              )}
            </Card>
          }
        /></OfficeFeed.Provider>
      )}
    </>
  );
}
