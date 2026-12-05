"use client";

import { useEffect, useState } from "react";
import { Badge } from "./badges";
import { Card, PrimaryButton } from "./ui";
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
  workspaceOptions?: AgentCapabilityGrant[];
}

export function ResolvedCapabilities({ businessId, agentId }: { businessId: string; agentId: string }) {
  const [result, setResult] = useState<AgentCapabilities | "error" | null>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const path = `/api/v1/businesses/${encodeURIComponent(businessId)}/agents/${encodeURIComponent(agentId)}/capabilities`;
  useEffect(() => {
    const controller = new AbortController();
    void api<AgentCapabilities>(path, { signal: controller.signal }).then(
      (value) => { if (!controller.signal.aborted) setResult(value.agentId === agentId ? value : "error"); },
      () => { if (!controller.signal.aborted) setResult("error"); },
    );
    return () => controller.abort();
  }, [path, agentId]);

  const options = result && result !== "error" ? result.workspaceOptions ?? [] : [];
  const checked = draft ?? (result && result !== "error" ? result.capabilities.map((item) => item.id) : []);

  async function saveWorkspace() {
    if (draft === null || saving) return;
    setSaving(true);
    setFeedback("");
    try {
      const updated = await api<AgentCapabilities>(path, {
        method: "PATCH",
        body: { workspace: options.filter((item) => checked.includes(item.id)).map((item) => item.id) },
      });
      if (updated.agentId !== agentId) throw new Error("The agent changed while saving.");
      setResult(updated);
      setDraft(null);
      setFeedback("Workspace capabilities saved.");
    } catch {
      setFeedback("Could not save workspace capabilities. Verify your access and try again.");
    } finally {
      setSaving(false);
    }
  }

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
      {options.length > 0 && (
        <form className="space-y-3 border-t border-line pt-3" onSubmit={(event) => { event.preventDefault(); void saveWorkspace(); }}>
          <fieldset disabled={saving} className="space-y-2">
            <legend className="font-semibold text-fg">Local Runtime access</legend>
            <p className="text-caption text-fg-muted">Desktop must allow the project folder. Each write requires confirmation in Desktop.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {options.map((option) => (
                <label key={option.id} className="flex items-center gap-2 text-caption">
                  <input type="checkbox" checked={checked.includes(option.id)} onChange={(event) => {
                    setFeedback("");
                    setDraft(event.target.checked ? [...checked, option.id] : checked.filter((id) => id !== option.id));
                  }} />
                  {option.title}
                </label>
              ))}
            </div>
          </fieldset>
          <PrimaryButton type="submit" disabled={draft === null || saving}>{saving ? "Saving…" : "Save workspace access"}</PrimaryButton>
          <p role="status" className="text-caption text-fg-muted">{feedback}</p>
        </form>
      )}
    </Card>
  );
}
