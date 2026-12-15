"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, Check, Circle } from "lucide-react";
import { api } from "@/lib/api";
import { Card } from "@/components/system/ui";

type Connection = { id: string; enabled: boolean };
type Routing = { routingEnabled: boolean; selections: { agentId: string | null; connectionId: string | null }[] };

export function WorkspaceSetup({ businessId, hasAgents, hasProject }: {
  businessId: string; hasAgents: boolean | null; hasProject: boolean | null;
}) {
  const [status, setStatus] = useState<{ connection: boolean; model: boolean } | "unknown" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const url = `/api/v1/businesses/${encodeURIComponent(businessId)}/providers`;
    void Promise.all([
      api<Connection[]>(url, { signal: controller.signal }),
      api<Routing>(`${url}/selection`, { signal: controller.signal }),
    ]).then(([connections, routing]) => {
      if (controller.signal.aborted) return;
      const active = connections.filter((row) => row.enabled);
      const selection = routing.selections.find((row) => row.agentId === null);
      setStatus({
        connection: active.length > 0,
        model: routing.routingEnabled && active.some((row) => row.id === selection?.connectionId),
      });
    }).catch(() => { if (!controller.signal.aborted) setStatus("unknown"); });
    return () => controller.abort();
  }, [businessId]);
  const provider = status && status !== "unknown" ? status : null;
  const steps = [
    { label: "Select a business", ready: true, href: "/settings#businesses" },
    { label: "Enable a provider connection", ready: provider?.connection, href: "/settings#models" },
    { label: "Set the business default model", ready: provider?.model, href: "/settings#models" },
    { label: "Activate your first agent", ready: hasAgents, href: "/agents" },
    { label: "Create your first project", ready: hasProject, href: "/projects/new" },
  ];
  if (steps.every((step) => step.ready)) return null;
  return <Card className="p-4 sm:p-5">
    <h2 className="text-heading-sm font-semibold">Set up this workspace</h2>
    <p className="mt-1 text-caption text-fg-muted">LIVE uses saved business settings and real execution. Provider availability is checked separately in Models &amp; Providers.</p>
    <ol className="mt-3 divide-y divide-line">
      {steps.map(({ label, ready, href }) => {
        const Icon = ready ? Check : Circle;
        return <li key={label}>
          <Link href={href} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control py-2 text-caption hover:text-brand">
            <Icon className={ready ? "size-4 text-brand" : "size-4 text-fg-subtle"} aria-hidden />
            <span className="font-medium">{label}</span>
            <span className="ms-auto text-label text-fg-muted">{ready ? "Complete" : ready === false ? "To do" : "Not verified"}</span>
            <ArrowUpRight className="size-3 text-fg-subtle" aria-hidden />
          </Link>
        </li>;
      })}
    </ol>
    <p className="mt-3 text-caption text-fg-muted">For local files, open the project workspace in Fluxus Desktop. Review the Team Lead plan before starting the run.</p>
  </Card>;
}
