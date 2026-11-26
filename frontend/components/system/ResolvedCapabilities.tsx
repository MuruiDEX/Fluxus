"use client";

import { useEffect, useState } from "react";
import { Badge } from "./badges";
import { Card } from "./ui";
import { api } from "@/lib/api";

interface AgentCapabilityGrant {
  id: string;
  title: string;
  description: string;
  risk: string;
  approvalRequired: boolean;
}

interface AgentCapabilities {
  agentId: string;
  enabled: boolean;
  capabilities: AgentCapabilityGrant[];
}

export function ResolvedCapabilities({ businessId, agentId }: { businessId: string; agentId: string }) {
  const [result, setResult] = useState<AgentCapabilities | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const path = `/api/v1/businesses/${encodeURIComponent(businessId)}/agents/${encodeURIComponent(agentId)}/capabilities`;
    void api<AgentCapabilities>(path, { signal: controller.signal }).then(
      (value) => { if (!controller.signal.aborted) setResult(value.agentId === agentId ? value : "error"); },
      () => { if (!controller.signal.aborted) setResult("error"); },
    );
    return () => controller.abort();
  }, [businessId, agentId]);

  return (
    <Card className="flux-panel space-y-2 p-4">
      <h2 className="text-heading-sm font-semibold text-fg">Execution capabilities</h2>
      <p className="text-caption text-fg-muted">Grants resolved by the server for this profile. Integration access depends on the business connection.</p>
      {result === null ? <p role="status" className="text-caption text-fg-muted">Loading capability grants…</p>
        : result === "error" ? <p role="status" className="text-caption text-warning-fg">Capability grants are unavailable.</p>
        : !result.enabled || result.capabilities.length === 0 ? <p className="text-caption text-fg-muted">No execution capabilities are granted to this profile.</p>
        : <ul className="grid gap-2 sm:grid-cols-2">
          {result.capabilities.map((item) => (
            <li key={item.id} className="rounded-control border border-line bg-surface-sunken p-2.5 text-caption">
              <p className="font-semibold text-fg">{item.title}</p>
              <p className="mb-1.5 text-fg-muted">{item.description}</p>
              <Badge tone={item.approvalRequired ? "warning" : "neutral"}>
                {item.approvalRequired ? "Human approval required" : item.risk === "read" ? "Read access" : "No approval required"}
              </Badge>
            </li>
          ))}
        </ul>}
    </Card>
  );
}
