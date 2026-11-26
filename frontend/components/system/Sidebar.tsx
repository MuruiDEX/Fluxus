"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Bot,
  Brain,
  Briefcase,
  Building2,
  CheckSquare,
  ChevronDown,
  FileText,
  FlaskConical,
  Globe,
  Home,
  KanbanSquare,
  Layers,
  Megaphone,
  Palette,
  Plug,
  ReceiptText,
  ShoppingBag,
  Sparkles,
  Users,
  Wallet,
  Zap,
} from "lucide-react";
import { Avatar, Badge } from "./badges";
import { FluxusMark } from "./FluxusMark";
import { useAgents, useApprovals, useBusiness } from "@/lib/store/app";
import { useSession } from "@/lib/store/auth";
import { isLiveContext, useLiveAgentsList, useLiveApprovals } from "@/lib/store/live";
import { runtimeMode } from "@/lib/runtime-config";

interface NavItem {
  href: string;
  label: string;
  icon: typeof Home;
  badgeKind?: "office" | "approvals";
  /** The route exists as a clearly-labelled preview, not an operational tool. */
  planned?: boolean;
}

/**
 * Primary navigation stays short and matches the product language. Every
 * operational surface is reachable from here; previews carry a `Planned`
 * marker instead of pretending to be live.
 */
const primary: NavItem[] = [
  { href: "/", label: "Home", icon: Home },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/tasks", label: "Tasks", icon: CheckSquare },
  { href: "/departments", label: "Departments", icon: Building2 },
  { href: "/integrations", label: "Integrations", icon: Plug },
  { href: "/marketplace", label: "Marketplace", icon: ShoppingBag },
  { href: "/automations", label: "Automation", icon: Zap, planned: true },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
];

const groups: { label: string; items: NavItem[] }[] = [
  {
    label: "Workspace",
    items: [
      { href: "/office", label: "AI Office", icon: Sparkles, badgeKind: "office" },
      { href: "/projects", label: "Projects", icon: Briefcase },
      { href: "/approvals", label: "Approvals", icon: Layers, badgeKind: "approvals" },
      { href: "/activity", label: "Activity", icon: ReceiptText },
      { href: "/usage", label: "Usage", icon: Wallet },
      { href: "/brain", label: "Business Brain", icon: Brain },
    ],
  },
  {
    label: "Business surfaces",
    items: [
      { href: "/crm", label: "CRM", icon: KanbanSquare, planned: true },
      { href: "/customers", label: "Customers", icon: Users, planned: true },
      { href: "/marketing", label: "Marketing", icon: Megaphone, planned: true },
      { href: "/finance", label: "Finance", icon: Wallet, planned: true },
      { href: "/research", label: "Research", icon: FlaskConical, planned: true },
      { href: "/brand", label: "Brand Studio", icon: Palette, planned: true },
      { href: "/website", label: "Website Studio", icon: Globe, planned: true },
      { href: "/documents", label: "Documents", icon: FileText, planned: true },
    ],
  },
];

function OfficeBadge() {
  const status = useSession((s) => s.status);
  const currentBusinessId = useSession((s) => s.currentBusinessId);
  const demoWorking = useAgents(
    (s) =>
      s.agents.filter(
        (agent) => agent.hired && (agent.status === "working" || agent.status === "thinking"),
      ).length,
  );
  const liveWorking = useLiveAgentsList(
    (s) =>
      s.agents.filter(
        (agent) => agent.hired && (agent.status === "working" || agent.status === "thinking"),
      ).length,
  );
  // In a LIVE deployment the seed counts must never stand in for an unloaded
  // or unreachable server: fall back to zero, not to demo data.
  const working =
    runtimeMode === "live" || isLiveContext(status, currentBusinessId) ? liveWorking : demoWorking;
  if (working === 0) return null;
  return <BadgePill label={`${working}`} tone="brand" />;
}

function ApprovalsBadge() {
  const status = useSession((s) => s.status);
  const currentBusinessId = useSession((s) => s.currentBusinessId);
  const demoPending = useApprovals(
    (s) => s.approvals.filter((approval) => approval.status === "pending").length,
  );
  const livePending = useLiveApprovals(
    (s) => s.approvals.filter((approval) => approval.status === "pending").length,
  );
  const pending =
    runtimeMode === "live" || isLiveContext(status, currentBusinessId) ? livePending : demoPending;
  if (pending === 0) return null;
  return <BadgePill label={String(pending)} tone="warning" />;
}

function BadgePill({
  label,
  tone,
}: {
  label: string;
  tone: "brand" | "warning" | "neutral" | "success";
}) {
  return (
    <Badge tone={tone} size="sm" className="shrink-0 px-1.5 py-0 text-micro tabular-nums">
      {label}
    </Badge>
  );
}

function NavLink({ item, active, onNavigate }: { item: NavItem; active: boolean; onNavigate?: () => void }) {
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className="flux-nav-link group"
    >
      <item.icon aria-hidden="true" className="h-[17px] w-[17px] shrink-0" />
      <span className="relative min-w-0 flex-1 truncate">{item.label}</span>
      <span className="relative flex shrink-0 items-center gap-1">
        {item.badgeKind === "office" && <OfficeBadge />}
        {item.badgeKind === "approvals" && <ApprovalsBadge />}
        {item.planned && !item.badgeKind && (
          <span className="shrink-0 rounded-full border border-line bg-surface-sunken/80 px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wide text-fg-subtle">
            Soon
          </span>
        )}
      </span>
    </Link>
  );
}

function NavSection({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {label && (
        <p className="flex items-center gap-2 px-2.5 pb-1.5 text-micro font-semibold uppercase tracking-[0.16em] text-fg-subtle">
          <span className="truncate">{label}</span>
          <span aria-hidden="true" className="h-px flex-1 bg-line/70" />
        </p>
      )}
      {children}
    </div>
  );
}

export function SidebarLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <nav aria-label="Main navigation" className="flex flex-col gap-3">
      <NavSection>
        {primary.map((item) => (
          <NavLink key={item.href} item={item} active={isActive(item.href)} onNavigate={onNavigate} />
        ))}
      </NavSection>
      {groups.map((group) => {
        const links = group.items.map((item) => (
          <NavLink key={item.href} item={item} active={isActive(item.href)} onNavigate={onNavigate} />
        ));
        if (group.label === "Workspace") {
          return <NavSection key={group.label} label={group.label}>{links}</NavSection>;
        }
        return (
          <details key={group.label} open={group.items.some((item) => isActive(item.href)) || undefined}>
            <summary className="flux-nav-group">
              {group.label}
              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
            </summary>
            <NavSection>{links}</NavSection>
          </details>
        );
      })}

    </nav>
  );
}

export function WorkspaceFooter({ onNavigate }: { onNavigate?: () => void }) {
  const status = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const businessId = useSession((s) => s.currentBusinessId);
  const workspaceName = useSession((s) => s.currentBusinessId ? s.businessNames[s.currentBusinessId] : undefined);
  const demoOwner = useBusiness((s) => s.business.ownerName);
  const demoBusiness = useBusiness((s) => s.business.name);
  const live = runtimeMode === "live" || isLiveContext(status, businessId);
  const name = live ? user?.displayName ?? "Account" : demoOwner;
  const workspace = live ? workspaceName ?? "Live workspace" : demoBusiness;

  return (
    <Link href="/settings" onClick={onNavigate} aria-label={`Account settings for ${name}`} className="workspace-profile">
      <Avatar name={name} hue={226} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-caption font-semibold text-fg">{name}</span>
        <span className="block truncate text-micro text-fg-muted">{workspace}</span>
      </span>
      <BadgePill label={live ? "LIVE" : "DEMO"} tone={live ? "success" : "brand"} />
    </Link>
  );
}

export function SidebarBrand() {
  return (
    <Link
      href="/"
      className="group flex items-center gap-2.5 rounded-control px-1 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
    >
      <FluxusMark size={34} className="transition-transform duration-300 group-hover:scale-105" />
      <span className="min-w-0">
        <span className="block truncate text-body font-bold tracking-[0.22em] text-fg">FLUXUS</span>
        <span className="mt-0.5 block truncate text-micro font-medium uppercase tracking-[0.16em] text-fg-subtle">
          AI Business OS
        </span>
      </span>
    </Link>
  );
}

export function Sidebar() {
  return (
    <aside className="flux-sidebar hidden w-(--flux-sidebar-w) shrink-0 flex-col gap-5 border-r border-line px-3 pb-3 pt-5 lg:flex">
      <SidebarBrand />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Suspense>
          <SidebarLinks />
        </Suspense>
      </div>
      <WorkspaceFooter />
    </aside>
  );
}
