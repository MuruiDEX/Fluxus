"use client";

import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Bot,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Code2,
  Coins,
  HeartHandshake,
  Layers,
  ListChecks,
  Megaphone,
  Palette,
  Plug,
  Search,
  Settings2,
  ShoppingBag,
  Sparkles,
  UserPlus,
  Users,
  Wallet,
  Zap,
} from "lucide-react";
import { Avatar, ProgressBar, TaskStatusBadge } from "@/components/system/badges";
import { Card, Skeleton } from "@/components/system/ui";
import { cn } from "@/lib/cn";
import { goalHref } from "@/lib/intake-goal";
import { formatWhen } from "@/lib/live/datetime";
import { recentActivityText } from "@/lib/activity-text";
import type { ActivityEvent, Agent, Approval, Project, Task } from "@/lib/domain/types";

export type DataState = "idle" | "loading" | "ready" | "error";
export type DashboardMode = "demo" | "live";

export interface SpendSummary {
  amount: number;
  note: string;
  budget?: number;
  unknownCount?: number;
}

const money = (value: number) =>
  `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function SectionHeading({
  id,
  title,
  action,
  live,
}: {
  id: string;
  title: string;
  action?: { href: string; label: string };
  live?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div className="min-w-0">
        <h2 id={id} className="flex items-center gap-2 text-heading-sm font-semibold tracking-tight text-fg">
          {title}
          {live && (
            <span className="inline-flex items-center gap-1 rounded-full border border-success-line bg-success-soft px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wide text-success-fg">
              <span aria-hidden="true" className="animate-pulse-dot h-1.5 w-1.5 rounded-full bg-current" />
              Live
            </span>
          )}
        </h2>
      </div>
      {action && (
        <Link
          href={action.href}
          className="inline-flex items-center gap-1 text-caption font-semibold text-brand transition-colors hover:text-brand-hover"
        >
          {action.label}
          <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}

function StatTile({
  icon: Icon,
  label,
  value,
  hint,
  tone = "brand",
  children,
}: {
  icon: typeof Bot;
  label: string;
  value: string;
  hint: string;
  tone?: "brand" | "accent" | "holo" | "success";
  children?: React.ReactNode;
}) {
  const toneClass = {
    brand: "bg-brand-soft text-brand",
    accent: "bg-accent-soft text-accent",
    holo: "bg-holo-soft text-holo",
    success: "bg-success-soft text-success-fg",
  }[tone];

  return (
    <Card className="flux-stat dashboard-stat">
      <div className="relative flex items-start justify-between gap-2">
        <p className="dashboard-stat-value">
          {value}
        </p>
        <span
          className={cn(
            "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[0.6rem]",
            toneClass,
          )}
        >
          <Icon aria-hidden="true" className="h-4 w-4" />
        </span>
      </div>
      <p className="relative mt-1.5 text-caption font-semibold text-fg">{label}</p>
      <p className="relative mt-0.5 text-label leading-4 text-fg-subtle">{hint}</p>
      {children && <div className="relative mt-3">{children}</div>}
    </Card>
  );
}

export function SystemOverview({
  agents,
  tasks,
  approvals,
  spend,
  agentsState = "ready",
  tasksState = "ready",
  approvalsState = "ready",
  spendState = "ready",
}: {
  agents: Agent[];
  tasks: Task[];
  approvals: Approval[];
  spend: SpendSummary | null;
  agentsState?: DataState;
  tasksState?: DataState;
  approvalsState?: DataState;
  spendState?: DataState;
}) {
  const hired = agents.filter((agent) => agent.hired);
  const activeAgents = hired.filter((agent) =>
    ["working", "thinking", "reviewing"].includes(agent.status),
  );
  const available = hired.filter((agent) => agent.status === "available");
  const completedTasks = tasks.filter((task) => task.status === "completed");
  const pendingApprovals = approvals.filter((approval) => approval.status === "pending");
  return (
    <section aria-labelledby="overview-title">
      <h2 id="overview-title" className="sr-only">Workspace overview</h2>
      <div className="dashboard-stats">
        <StatTile
          icon={Bot}
          label="Active agents"
          value={agentsState === "error" ? "—" : agentsState !== "ready" ? "…" : String(activeAgents.length)}
          hint={
            agentsState === "error"
              ? "Team data unavailable"
              : agentsState !== "ready" ? "Loading team" : `${hired.length} hired · ${available.length} available`
          }
          tone="brand"
        >
          <div className="flex -space-x-1.5">
            {hired.slice(0, 5).map((agent) => (
              <span key={agent.id} className="ring-2 ring-surface">
                <Avatar name={agent.name} hue={agent.avatarHue} size={20} />
              </span>
            ))}
            {hired.length > 5 && (
              <span className="inline-flex h-5 items-center rounded-full bg-surface-sunken px-1.5 text-micro font-semibold text-fg-muted ring-2 ring-surface">
                +{hired.length - 5}
              </span>
            )}
          </div>
        </StatTile>

        <StatTile
          icon={ListChecks}
          label="Open tasks"
          value={tasksState === "error" ? "—" : tasksState !== "ready" ? "…" : String(tasks.length - completedTasks.length)}
          hint={
            tasksState === "error"
              ? "Task data unavailable"
              : tasksState !== "ready" ? "Loading tasks" : `${completedTasks.length} completed · ${tasks.length} total`
          }
          tone="accent"
        >
          {tasksState === "ready" && tasks.length > 0 && <div className="flex items-center gap-2">
            <ProgressBar
              value={tasks.length === 0 ? 0 : (completedTasks.length / tasks.length) * 100}
              className="h-1"
            />
            <span className="shrink-0 text-micro tabular-nums text-fg-subtle">
              {Math.round((completedTasks.length / tasks.length) * 100)}%
            </span>
          </div>}
        </StatTile>

        <StatTile
          icon={Coins}
          label="AI spend"
          value={
            spendState === "error"
              ? "—"
              : spendState !== "ready"
                ? "…"
                : spend
                  ? money(spend.amount)
                  : "—"
          }
          hint={
            spendState === "error"
              ? "Usage data unavailable"
              : spend
                ? spend.note
                : "No usage reported"
          }
          tone="holo"
        >
          {spend?.budget ? (
            <ProgressBar
              value={Math.min(100, (spend.amount / spend.budget) * 100)}
              className="h-1"
            />
          ) : Boolean(spend?.unknownCount) && (
            <p className="text-micro text-fg-subtle">
              {spend?.unknownCount} unpriced calls
            </p>
          )}
        </StatTile>

        <StatTile
          icon={CheckCircle2}
          label="Completed tasks"
          value={
            tasksState === "error" ? "—" : tasksState !== "ready" ? "…" : String(completedTasks.length)
          }
          hint={
            approvalsState === "error" ? "Approval data unavailable"
              : approvalsState !== "ready" ? "Loading approvals"
              : pendingApprovals.length > 0
              ? `${pendingApprovals.length} approval${pendingApprovals.length === 1 ? "" : "s"} waiting on you`
              : "Nothing waiting on you"
          }
          tone="success"
        >
          <Link
            href="/approvals"
            className="inline-flex items-center gap-1 text-micro font-semibold text-brand hover:text-brand-hover"
          >
            Approval inbox
            <ArrowRight aria-hidden="true" className="h-3 w-3" />
          </Link>
        </StatTile>
      </div>
    </section>
  );
}

function taskRank(task: Task) {
  switch (task.status) {
    case "working":
      return 0;
    case "waiting_approval":
      return 1;
    case "waiting_dependency":
      return 2;
    case "waiting_assets":
      return 3;
    case "not_started":
      return 4;
    case "failed":
      return 5;
    default:
      return 6;
  }
}

export function OperationsPanel({
  mode,
  tasks,
  agents,
  approvals,
  projects,
  state = "ready",
  error,
}: {
  mode: DashboardMode;
  tasks: Task[];
  agents: Agent[];
  approvals: Approval[];
  projects: Project[];
  state?: DataState;
  error?: string | null;
}) {
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const pendingApprovals = approvals.filter((approval) => approval.status === "pending");
  const failed = tasks.filter((task) => task.status === "failed");
  const completed = tasks.filter((task) => task.status === "completed");
  const visible = [...tasks].sort((a, b) => taskRank(a) - taskRank(b)).slice(0, 4);

  return (
    <section aria-labelledby="operations-title" className="min-w-0">
      <Card className="flux-panel relative flex h-full flex-col overflow-hidden p-4 sm:p-5">
        <div className="relative">
          <SectionHeading
            title="AI Operations"
            id="operations-title"
            action={{ href: "/office", label: "Open AI Office" }}
            live={mode === "live" && state === "ready"}
          />
        </div>

        {state === "error" ? (
          <p role="alert" className="mt-4 rounded-control border border-danger-line bg-danger-soft p-3 text-caption text-danger-fg">
            {error ?? "Operations data is unavailable."}
          </p>
        ) : state === "loading" || state === "idle" ? (
          <div role="status" aria-label="Loading operations" className="mt-4 flex flex-col gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3 rounded-control border border-line-subtle p-3">
                <Skeleton className="h-8 w-8 rounded-control" />
                <div className="flex-1">
                  <Skeleton className="h-3 w-2/3" />
                  <Skeleton className="mt-1.5 h-2.5 w-1/2" />
                </div>
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
            ))}
          </div>
        ) : visible.length === 0 ? (
          <p className="mt-4 rounded-control border border-dashed border-line bg-surface-sunken/50 p-4 text-caption text-fg-muted">
            No tasks yet. Create a task to give the AI team work.
          </p>
        ) : (
          <ul className="relative mt-4 flex flex-col">
            {visible.map((task) => {
              const owner = agentById.get(task.ownerAgentId);
              const project = projectById.get(task.projectId);
              const running = task.status === "working";
              return (
                <li key={task.id}>
                  <Link
                    href={project ? `/projects/${project.id}` : "/tasks"}
                    className="group -mx-1.5 flex items-start gap-3 rounded-control border-b border-line-subtle px-1.5 py-3 transition-colors hover:bg-surface-hover/60 last:border-0"
                  >
                    <span
                      className={cn(
                        "mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control border",
                        running
                          ? "border-brand/25 bg-gradient-to-br from-brand-solid to-accent text-on-brand shadow-card"
                          : "border-line bg-surface-sunken text-fg-subtle",
                      )}
                    >
                      {task.status === "failed" ? (
                        <CircleAlert aria-hidden="true" className="h-4 w-4" />
                      ) : task.status === "completed" ? (
                        <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                      ) : (
                        <Layers aria-hidden="true" className="h-4 w-4" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                        <p className="min-w-0 truncate text-body-sm font-semibold text-fg transition-colors group-hover:text-brand">
                          {task.title}
                        </p>
                        <TaskStatusBadge status={task.status} />
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-fg-subtle">
                        {owner ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <Avatar name={owner.name} hue={owner.avatarHue} size={16} />
                            <span className="truncate">
                              <span className="font-medium text-fg-muted">{owner.name}</span>
                              {" · "}
                              {owner.role}
                            </span>
                          </span>
                        ) : (
                          <span>Owner unavailable</span>
                        )}
                        {project && <span className="truncate">· {project.title}</span>}
                      </div>
                      {running && (
                        <div className="mt-2 flex items-center gap-2">
                          <ProgressBar value={task.progress} className="h-1" />
                          <span className="w-8 shrink-0 text-right text-micro font-semibold tabular-nums text-fg-muted">
                            {task.progress}%
                          </span>
                        </div>
                      )}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        <div className="relative mt-auto flex flex-col gap-2 pt-4">
          {pendingApprovals.length > 0 && (
            <Link
              href="/approvals"
              className="flex items-center justify-between gap-2 rounded-control border border-warning-line bg-warning-soft px-3 py-2 text-caption font-semibold text-warning-fg transition-colors hover:border-warning/50"
            >
              <span className="flex items-center gap-2">
                <CircleAlert aria-hidden="true" className="h-3.5 w-3.5" />
                {pendingApprovals.length} approval{pendingApprovals.length === 1 ? "" : "s"} need a decision
              </span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          )}
          {failed.length > 0 && (
            <Link
              href="/tasks"
              className="flex items-center justify-between gap-2 rounded-control border border-danger-line bg-danger-soft px-3 py-2 text-caption font-semibold text-danger-fg"
            >
              <span className="flex items-center gap-2">
                <CircleAlert aria-hidden="true" className="h-3.5 w-3.5" />
                {failed.length} task{failed.length === 1 ? "" : "s"} failed — retry from Tasks
              </span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          )}
          <div className="flex items-center justify-between text-caption text-fg-subtle">
            <span>
              {completed.length} completed · {tasks.length - completed.length} open
            </span>
            <Link href="/tasks" className="font-semibold text-brand hover:text-brand-hover">
              All tasks
            </Link>
          </div>
        </div>
      </Card>
    </section>
  );
}

interface DepartmentConfig {
  id: string;
  name: string;
  href: string;
  icon: typeof Megaphone;
  planned: boolean;
  roles: RegExp;
  tone: string;
}

const DEPARTMENTS: DepartmentConfig[] = [
  {
    id: "marketing",
    name: "Marketing",
    href: "/marketing",
    icon: Megaphone,
    planned: true,
    roles: /market/i,
    tone: "bg-brand-soft text-brand",
  },
  {
    id: "sales",
    name: "Sales",
    href: "/crm",
    icon: Users,
    planned: true,
    roles: /sales|crm|revenue/i,
    tone: "bg-accent-soft text-accent",
  },
  {
    id: "finance",
    name: "Finance",
    href: "/finance",
    icon: Wallet,
    planned: true,
    roles: /cfo|financ/i,
    tone: "bg-holo-soft text-holo",
  },
  {
    id: "engineering",
    name: "Engineering",
    href: "/projects",
    icon: Code2,
    planned: false,
    roles: /developer|engineer|web/i,
    tone: "bg-success-soft text-success-fg",
  },
  {
    id: "creative",
    name: "Creative",
    href: "/brand",
    icon: Palette,
    planned: true,
    roles: /design|brand|creative/i,
    tone: "bg-holo-soft text-holo",
  },
  {
    id: "operations",
    name: "Operations",
    href: "/office",
    icon: Settings2,
    planned: false,
    roles: /lead|operat/i,
    tone: "bg-brand-soft text-brand",
  },
  {
    id: "hr",
    name: "HR",
    href: "/agents",
    icon: UserPlus,
    planned: false,
    roles: /\bhr\b|people|recruit/i,
    tone: "bg-warning-soft text-warning-fg",
  },
  {
    id: "customer-success",
    name: "Customer Success",
    href: "/customers",
    icon: HeartHandshake,
    planned: true,
    roles: /support|customer/i,
    tone: "bg-accent-soft text-accent",
  },
];

export function DepartmentsPanel({
  agents,
  state = "ready",
}: {
  agents: Agent[];
  state?: DataState;
}) {
  const hired = agents.filter((agent) => agent.hired);

  return (
    <section aria-labelledby="departments-title" className="min-w-0">
      <Card className="flux-panel flex h-full flex-col p-4 sm:p-5">
        <SectionHeading
          title="AI Departments"
          id="departments-title"
          action={{ href: "/departments", label: "Manage" }}
        />
        <div className="dashboard-departments mt-3 grid grid-cols-2 gap-2">
          {DEPARTMENTS.map((department) => {
            const Icon = department.icon;
            const matched = hired.filter((agent) => department.roles.test(agent.role)).length;
            return (
              <Link
                key={department.id}
                href={department.href}
                aria-label={`${department.name} — ${department.planned ? "planned" : "workspace available"}`}
                className="flux-stat group relative rounded-control p-2.5"
              >
                <div className="flex items-start justify-between gap-1">
                  <span
                    className={cn(
                      "inline-flex h-7 w-7 items-center justify-center rounded-[0.6rem]",
                      department.tone,
                    )}
                  >
                    <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                  </span>
                  <span
                    className={cn(
                      "mt-1 h-1.5 w-1.5 shrink-0 rounded-full shadow-[0_0_8px_currentColor]",
                      department.planned ? "bg-warning-fg" : "bg-success-fg",
                    )}
                    title={department.planned ? "Planned surface" : "Operational workspace"}
                  />
                </div>
                <p className="mt-1.5 text-caption font-semibold leading-tight text-fg">{department.name}</p>
                <p className="mt-1.5 truncate text-micro font-medium text-fg-muted">
                  {state === "loading" || state === "idle"
                    ? "Loading agents…"
                    : state === "error"
                      ? "Team unavailable"
                      : matched > 0
                        ? `${matched} AI role${matched === 1 ? "" : "s"}`
                        : "No assigned agent"}
                </p>
                {department.planned && <span className="text-micro text-warning-fg">Planned</span>}
              </Link>
            );
          })}
        </div>
      </Card>
    </section>
  );
}

const QUICK_ACTIONS = [
  { label: "Integrations", href: "/integrations", icon: Plug, planned: false },
  { label: "Agents", href: "/agents", icon: Bot, planned: false },
  { label: "Marketplace", href: "/marketplace", icon: ShoppingBag, planned: false },
  { label: "Analytics", href: "/analytics", icon: BarChart3, planned: false },
  { label: "Automation", href: "/automations", icon: Zap, planned: true },
  { label: "Creative Studio", href: "/brand", icon: Palette, planned: true },
];

export function QuickActions() {
  return (
    <section aria-labelledby="quick-actions-title" className="min-w-0">
      <Card className="flux-panel flex h-full flex-col p-4 sm:p-5">
        <SectionHeading id="quick-actions-title" title="Quick actions" />
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.label}
                href={action.href}
                className="flux-stat group flex flex-col gap-2 rounded-control p-3"
              >
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[0.6rem] bg-gradient-to-br from-brand-soft to-accent-soft text-brand ring-1 ring-inset ring-brand/10 transition-all duration-200 group-hover:from-brand-solid group-hover:to-accent group-hover:text-on-brand">
                  <Icon aria-hidden="true" className="h-4 w-4" />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1 text-caption font-semibold text-fg">
                    <span className="truncate">{action.label}</span>
                    <ArrowUpRight
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 text-fg-subtle transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-brand"
                    />
                  </span>
                  {action.planned && <span className="text-micro text-fg-subtle">Planned preview</span>}
                </span>
              </Link>
            );
          })}
        </div>
      </Card>
    </section>
  );
}

const ASSISTANT_ACTIONS = [
  { label: "Draft a marketing goal", href: goalHref("Create a marketing campaign for the business.") },
  { label: "View business analytics", href: "/analytics" },
  { label: "Open the AI Office", href: "/office" },
  { label: "Find an AI specialist", href: "/marketplace" },
];

export function CommandPanel({
  mode,
  degraded,
  onOpen,
}: {
  mode: DashboardMode;
  degraded?: boolean;
  onOpen: () => void;
}) {
  return (
    <details open className="dashboard-assistant flux-panel rounded-card">
      <summary className="dashboard-assistant-summary">
        <span className="dashboard-assistant-icon"><Sparkles aria-hidden="true" size={19} /></span>
        <span className="min-w-0 flex-1 font-semibold text-fg">Fluxus Assistant</span>
        <ChevronRight aria-hidden="true" className="dashboard-assistant-chevron h-4 w-4 shrink-0 text-fg-subtle" />
      </summary>
      <div className="dashboard-assistant-content">
        <p className="flex items-center gap-1.5 text-caption text-fg-muted">
          <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", degraded ? "bg-warning-fg" : mode === "live" ? "bg-success-fg" : "bg-brand")} />
          {degraded ? "Some workspace data is unavailable" : mode === "live" ? "Live workspace" : "Demo workspace"}
        </p>
        <ul className="mt-3 flex flex-col gap-1.5">
          {ASSISTANT_ACTIONS.map((action) => (
            <li key={action.href}>
              <Link href={action.href} className="dashboard-assistant-action">
                <ArrowUpRight aria-hidden="true" className="h-4 w-4 shrink-0 text-brand" />
                <span className="min-w-0 flex-1">{action.label}</span>
              </Link>
            </li>
          ))}
        </ul>
        <button type="button" onClick={onOpen} className="dashboard-assistant-search">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-brand" />
          <span className="flex-1">Open command palette</span>
          <kbd className="rounded border border-line px-1.5 py-0.5 text-micro">Ctrl K</kbd>
        </button>
      </div>
    </details>
  );
}

/** Module-scope row: declaring it inside the panel would remount on render. */
function HealthRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line-subtle py-1.5 last:border-0">
      <span className="text-caption text-fg-subtle">{label}</span>
      <span className="truncate text-caption font-semibold tabular-nums text-fg">{value}</span>
    </div>
  );
}

export function HealthPanel({
  mode,
  pendingApprovals,
  activeTasks,
  totalTasks,
  healthScore,
  lastActivity,
  degraded,
  tasksState = "ready",
  approvalsState = "ready",
}: {
  mode: DashboardMode;
  pendingApprovals: number;
  activeTasks: number;
  totalTasks: number;
  healthScore?: number;
  lastActivity?: string;
  degraded?: boolean;
  tasksState?: DataState;
  approvalsState?: DataState;
}) {
  const stateLabel = degraded
    ? "Attention needed"
    : pendingApprovals > 0
      ? "Approvals waiting"
      : mode === "demo" ? "Simulated" : "Server connected";
  const stateTone = degraded
    ? "text-danger-fg"
    : pendingApprovals > 0
      ? "text-warning-fg"
      : mode === "demo" ? "text-brand" : "text-success-fg";

  return (
    <Card className="flux-panel p-4 sm:p-5">
      <div className="flex flex-col items-start gap-1">
        <h2 className="text-heading-sm font-semibold text-fg">Workspace status</h2>
        <span className={cn("flex items-center gap-1.5 text-caption font-medium", stateTone)}>
          <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full bg-current", !degraded && "animate-pulse-dot")} />
          {stateLabel}
        </span>
      </div>
      <div className="mt-2 flex flex-col">
        <HealthRow label="Data source" value={mode === "live" ? "Server" : "Demo fixture"} />
        <HealthRow label="Pending approvals" value={approvalsState === "ready" ? String(pendingApprovals) : "—"} />
        <HealthRow label="Active work" value={tasksState === "ready" ? `${activeTasks} of ${totalTasks} tasks` : "—"} />
        {typeof healthScore === "number" && (
          <HealthRow label="Business health" value={`${healthScore}/100`} />
        )}
        {lastActivity && <HealthRow label="Last activity" value={formatWhen(lastActivity)} />}
      </div>
    </Card>
  );
}

function activityTone(kind: ActivityEvent["kind"]) {
  switch (kind) {
    case "approval":
      return "bg-warning-fg";
    case "result":
      return "bg-success-fg";
    case "system":
      return "bg-info";
    default:
      return "bg-brand";
  }
}

export function RecentActivity({
  events,
  state = "ready",
  error,
}: {
  events: ActivityEvent[];
  state?: DataState;
  error?: string | null;
}) {
  return (
    <section aria-labelledby="activity-title" className="min-w-0">
      <Card className="flux-panel flex h-full flex-col p-4 sm:p-5">
        <SectionHeading
          title="Recent activity"
          id="activity-title"
          action={{ href: "/activity", label: "View all" }}
        />
        {state === "error" ? (
          <p role="alert" className="mt-3 rounded-control border border-danger-line bg-danger-soft p-3 text-caption text-danger-fg">
            {error ?? "Activity is unavailable."}
          </p>
        ) : state === "loading" || state === "idle" ? (
          <div role="status" aria-label="Loading activity" className="mt-3 flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-2">
                <Skeleton className="h-2 w-2 rounded-full" />
                <Skeleton className="h-3 flex-1" />
                <Skeleton className="h-3 w-12" />
              </div>
            ))}
          </div>
        ) : events.length === 0 ? (
          <p className="mt-3 rounded-control border border-dashed border-line bg-surface-sunken/50 p-3 text-caption text-fg-muted">
            No activity recorded yet.
          </p>
        ) : (
          <ul className="mt-2 flex flex-col">
            {events.slice(0, 4).map((event) => (
              <li
                key={event.id}
                className="flex items-start gap-2 border-b border-line-subtle py-2 last:border-0"
              >
                <span
                  aria-hidden="true"
                  className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", activityTone(event.kind))}
                />
                <p className="min-w-0 flex-1 text-caption leading-5 text-fg-muted">
                  {event.agentName && !/^[a-f0-9]{32}$/i.test(event.agentName) && (
                    <span className="font-semibold text-fg">{event.agentName} — </span>
                  )}
                  {recentActivityText(event.text)}
                </p>
                <span title={event.at} className="shrink-0 text-micro text-fg-subtle">{formatWhen(event.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  );
}
