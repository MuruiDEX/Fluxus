"use client";

import { useRef, useState } from "react";
import { motion } from "framer-motion";
import { Bell, LogIn, LogOut, Menu, Moon, Plus, Search, Sun, X } from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/cn";
import { toggledTheme } from "@/lib/account";
import { useApprovals, useUI } from "@/lib/store/app";
import { useSession } from "@/lib/store/auth";
import { isLiveContext, useLiveApprovals } from "@/lib/store/live";
import { runtimeMode } from "@/lib/runtime-config";
import { BusinessSwitcher } from "./BusinessSwitcher";
import { SidebarBrand, SidebarLinks, WorkspaceFooter } from "./Sidebar";
import { FluxusMark } from "./FluxusMark";
import { Avatar, Badge } from "./badges";
import { buttonClass, IconButton } from "./controls";
import { PrimaryLink } from "./ui";
import { transition } from "@/lib/motion";
import { useModalSurface } from "@/lib/use-modal-surface";
import { Tooltip } from "./Tooltip";

export function TopBar() {
  const setCommandOpen = useUI((s) => s.setCommandOpen);
  const { resolvedTheme, setTheme } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const status = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const logout = useSession((s) => s.logout);
  const currentBusinessId = useSession((s) => s.currentBusinessId);
  const demoPending = useApprovals(
    (s) => s.approvals.filter((approval) => approval.status === "pending").length,
  );
  const livePending = useLiveApprovals(
    (s) => s.approvals.filter((approval) => approval.status === "pending").length,
  );
  // LIVE never borrows seed badge counts while the session is unresolved.
  const pending =
    runtimeMode === "live" || isLiveContext(status, currentBusinessId) ? livePending : demoPending;
  const displayName =
    status === "authenticated" && user
      ? user.displayName
      : runtimeMode === "live"
        ? "Guest"
        : "Demo operator";
  const router = useRouter();

  const live = runtimeMode === "live" || isLiveContext(status, currentBusinessId);
  const system = !live
    ? { label: "Demo · simulated", dot: "bg-brand", tone: "text-brand" }
    : {
        unknown: { label: "Checking session", dot: "bg-brand", tone: "text-fg-muted" },
        unreachable: { label: "Backend unreachable", dot: "bg-danger-fg", tone: "text-danger-fg" },
        anonymous: { label: "Live · signed out", dot: "bg-warning-fg", tone: "text-warning-fg" },
        authenticated: { label: "Live session", dot: "bg-success-fg", tone: "text-success-fg" },
      }[status];

  useModalSurface(drawerRef, menuOpen, { onEscape: () => setMenuOpen(false) });

  return (
    <>
      <header className="flux-toolbar flex h-(--flux-topbar-h) shrink-0 items-center gap-2 px-3 sm:gap-3 sm:px-4 lg:px-7">
        <IconButton
          variant="outline"
          label="Open navigation"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? "mobile-navigation" : undefined}
          onClick={() => setMenuOpen(true)}
          className="shrink-0 lg:hidden"
        >
          <Menu className="h-4 w-4" />
        </IconButton>
        <Link href="/" aria-label="Fluxus home" className="hidden shrink-0 min-[370px]:inline-flex lg:hidden">
          <FluxusMark size={28} />
        </Link>
        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className="group flex h-10 min-w-9 max-w-lg flex-1 items-center gap-2 overflow-hidden rounded-full border border-line/80 bg-surface px-2.5 text-body-sm text-fg-muted transition-colors hover:border-brand/35 hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus sm:px-3"
        >
          <Search className="h-4 w-4 shrink-0 transition-colors group-hover:text-brand" />
          <span className="flex-1 truncate text-left">Search Fluxus…</span>
          <kbd className="hidden rounded-md border border-line bg-surface/80 px-1.5 py-0.5 text-micro font-semibold text-fg-muted sm:block">
            Ctrl K
          </kbd>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span className="hidden items-center gap-2 rounded-full border border-line/70 bg-surface px-3 py-1.5 text-caption font-medium md:inline-flex">
            <span
              aria-hidden="true"
              className={cn("h-1.5 w-1.5 rounded-full shadow-[0_0_8px_currentColor]", system.dot)}
            />
            <span className={system.tone}>{system.label}</span>
          </span>
          <Tooltip
            label={
              resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
          >
            <IconButton
              variant="outline"
              label="Toggle theme"
              onClick={() => setTheme(toggledTheme(resolvedTheme))}
            >
              <Sun className="hidden h-4 w-4 dark:block" />
              <Moon className="h-4 w-4 dark:hidden" />
            </IconButton>
          </Tooltip>
          <Tooltip label={pending > 0 ? `${pending} pending approvals` : "Approvals"}>
            <Link
              href="/approvals"
              className={buttonClass({ variant: "outline", iconOnly: true })}
              aria-label="Approvals"
            >
              <Bell className="h-4 w-4" />
              {pending > 0 && (
                <Badge
                  tone="danger"
                  size="xs"
                  className="absolute -right-1 -top-1 h-4 min-w-4 justify-center px-1 py-0 leading-none shadow-card"
                >
                  {pending}
                </Badge>
              )}
            </Link>
          </Tooltip>
          <PrimaryLink href="/projects/new" className="hidden rounded-full sm:inline-flex">
            <Plus className="h-4 w-4" /> New Project
          </PrimaryLink>
          <Tooltip label="Account settings">
            <Link
              href="/settings"
              aria-label="Account settings"
              className="hidden rounded-full transition-opacity sm:inline-flex hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <Avatar name={displayName} hue={217} />
            </Link>
          </Tooltip>
          <BusinessSwitcher />
          {status === "authenticated" && user ? (
            <Tooltip label={`Log out ${user.email}`}>
              <IconButton
                variant="outline"
                label="Log out"
                onClick={async () => {
                  await logout();
                  router.push("/login");
                }}
              >
                <LogOut className="h-4 w-4" />
              </IconButton>
            </Tooltip>
          ) : (
            status !== "unknown" && (
              <Link
                href="/login"
                aria-label="Log in"
                className={buttonClass({ variant: "outline", iconOnly: true })}
              >
                <LogIn className="h-4 w-4" />
              </Link>
            )
          )}
        </div>
      </header>

      {menuOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={transition.fast}
          className="fixed inset-0 z-50 bg-overlay lg:hidden"
          onClick={() => setMenuOpen(false)}
        >
          <motion.div
            ref={drawerRef}
            initial={{ x: -280, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={transition.base}
            onClick={(e) => e.stopPropagation()}
            id="mobile-navigation"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="flux-sidebar flex h-full w-[min(276px,90vw)] flex-col gap-4 overflow-y-auto overscroll-contain border-r border-line px-3 pb-4 pt-3"
          >
            <div className="flex items-center justify-between gap-2">
              <SidebarBrand />
              <IconButton
                variant="ghost"
                size="sm"
                label="Close navigation"
                onClick={() => setMenuOpen(false)}
              >
                <X className="h-4 w-4" />
              </IconButton>
            </div>
            <div className="flux-hairline h-px w-full" />
            <SidebarLinks onNavigate={() => setMenuOpen(false)} />
            <div className="mt-auto">
              <WorkspaceFooter onNavigate={() => setMenuOpen(false)} />
            </div>
          </motion.div>
        </motion.div>
      )}
    </>
  );
}
