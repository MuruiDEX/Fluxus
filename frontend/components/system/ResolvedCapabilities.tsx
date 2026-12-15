"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/system/controls";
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
  canEdit?: boolean;
  knowledgeAccess?: boolean;
  prerequisiteAccess?: boolean;
  aiBudget?: string | null;
  confirmedAiCost?: string;
  estimatedAiCost?: string;
  unsettledAiCost?: string;
}

export function ResolvedCapabilities({ businessId, agentId }: { businessId: string; agentId: string }) {
  const [result, setResult] = useState<AgentCapabilities | "error" | null>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [budget, setBudget] = useState<string | null>(null);
  const [knowledge, setKnowledge] = useState<boolean | null>(null);
  const [prerequisites, setPrerequisites] = useState<boolean | null>(null);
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
  const profile = result && result !== "error" ? result : null;
  const checked = draft ?? (result && result !== "error" ? result.capabilities.map((item) => item.id) : []);
  const dirty = draft !== null || budget !== null || knowledge !== null || prerequisites !== null;

  async function saveGrants() {
    if (!dirty || saving) return;
    setSaving(true);
    setFeedback("");
    try {
      const updated = await api<AgentCapabilities>(path, {
        method: "PATCH",
        body: {
          workspace: draft === null ? undefined : options
            .filter((item) => checked.includes(item.id)).map((item) => item.id),
          knowledgeAccess: knowledge ?? undefined,
          prerequisiteAccess: prerequisites ?? undefined,
          aiBudget: budget === null ? undefined : (budget.trim() || null),
        },
      });
      if (updated.agentId !== agentId) throw new Error("The agent changed while saving.");
      setResult(updated);
      setDraft(null);
      setBudget(null);
      setKnowledge(null);
      setPrerequisites(null);
      setFeedback("Execution settings saved.");
    } catch {
      setFeedback("Could not save execution settings. Check your access and the amount, then retry.");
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
      {profile && <dl className="grid gap-2 border-t border-line pt-3 text-caption sm:grid-cols-2">
        <div><dt className="text-fg-muted">Agent AI limit</dt><dd>{profile.aiBudget == null ? "No agent limit" : `$${profile.aiBudget}`}</dd></div>
        <div><dt className="text-fg-muted">Confirmed / estimated</dt><dd>${profile.confirmedAiCost ?? "0.00"} / ${profile.estimatedAiCost ?? "0.00"}</dd></div>
        <div><dt className="text-fg-muted">Reserved or unresolved</dt><dd>${profile.unsettledAiCost ?? "0.00"}</dd></div>
        <div><dt className="text-fg-muted">Business Brain</dt><dd>{profile.knowledgeAccess ? "Search allowed" : "Search unavailable"}</dd></div>
      </dl>}
      {profile?.canEdit && (
        <form className="space-y-3 border-t border-line pt-3" onSubmit={(event) => { event.preventDefault(); void saveGrants(); }}>
          <fieldset disabled={saving} className="space-y-3">
            <legend className="font-semibold text-fg">Execution settings</legend>
            <label className="block max-w-xs space-y-1 text-caption">
              <span>Agent AI limit (USD)</span>
              <Input inputMode="decimal" pattern="[0-9]{1,10}([.][0-9]{1,2})?" placeholder="No agent limit"
                value={budget ?? profile.aiBudget ?? ""} onChange={(event) => setBudget(event.target.value)} />
              <span className="block text-fg-muted">Leave blank for no agent limit. Usage is cumulative across this business’s projects.</span>
            </label>
            {options.length > 0 && <label className="flex items-center gap-2 text-caption">
              <input type="checkbox" checked={knowledge ?? profile.knowledgeAccess ?? false}
                onChange={(event) => setKnowledge(event.target.checked)} />
              Allow this agent to search Business Brain
            </label>}
            {options.length > 0 && <label className="flex items-center gap-2 text-caption">
              <input type="checkbox" checked={prerequisites ?? profile.prerequisiteAccess ?? false}
                onChange={(event) => setPrerequisites(event.target.checked)} />
              Allow this agent to read results from its task dependencies
            </label>}
            {options.length > 0 && <>
            <p className="font-semibold text-fg">Local Runtime access</p>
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
            </>}
          </fieldset>
          <PrimaryButton type="submit" disabled={!dirty || saving}>{saving ? "Saving…" : "Save execution settings"}</PrimaryButton>
          <p role="status" className="text-caption text-fg-muted">{feedback}</p>
        </form>
      )}
    </Card>
  );
}
