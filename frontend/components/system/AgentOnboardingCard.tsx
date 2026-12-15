"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AgentProfileForm } from "@/components/system/AgentProfileForm";
import { AgentModelSettings } from "@/components/system/ModelProviders";
import { ResolvedCapabilities } from "@/components/system/ResolvedCapabilities";
import { Button } from "@/components/system/controls";
import { api } from "@/lib/api";
import { useLiveAgents } from "@/lib/store/live";

type Connection = { id: string; name: string; model: string; enabled: boolean };

export function AgentOnboardingCard({ businessId, goal, onContinue }: {
  businessId: string; goal: string; onContinue: () => void;
}) {
  const [agentId, setAgentId] = useState<string | null>(null);
  const [models, setModels] = useState<Connection[] | null>(null);
  const cohort = /\bcohorts?\b|когорт/iu.test(goal);
  const analysis = cohort || /\b(analy[sz]e|analysis|metrics)\b|анализ/iu.test(goal);
  const files = /\b(file|workspace|save|write|markdown)\b|файл|сохран/iu.test(goal);
  const proposal = {
    name: cohort ? "Cohort Analyst" : analysis ? "Data Analyst" : "Project Specialist",
    role: analysis ? "Analyst" : "Specialist",
    instructions: analysis
      ? "Analyze the supplied evidence, show calculations, and explain limitations."
      : "Complete assigned tasks using the approved brief. Document assumptions and verify deliverables.",
  };
  useEffect(() => {
    const controller = new AbortController();
    void api<Connection[]>(`/api/v1/businesses/${encodeURIComponent(businessId)}/providers`, {
      signal: controller.signal,
    }).then(rows => {
      if (!controller.signal.aborted) setModels(rows.filter(row => row.enabled));
    }).catch(() => {
      if (!controller.signal.aborted) setModels([]);
    });
    return () => controller.abort();
  }, [businessId]);

  return <section aria-label="Agent proposal" className="space-y-3 rounded-card border border-line bg-surface p-4">
    <header>
      <h3 className="text-heading-sm font-semibold">Team Lead · Add an agent to this brief</h3>
      <p className="text-caption text-fg-muted">The brief is saved. Review the suggested profile or enable an existing agent before continuing.</p>
    </header>
    {!agentId ? <>
      <dl className="grid gap-2 text-caption sm:grid-cols-2">
        <div><dt className="font-semibold">Configured models</dt><dd className="break-words">
          {models === null ? "Checking configured models…" : models.length
            ? models.map(row => `${row.name} · ${row.model}`).join(", ")
            : "No enabled model connection was found."}
        </dd></div>
        <div><dt className="font-semibold">Suggested agent budget</dt><dd>USD 1. Set the limit after creating the profile.</dd></div>
        <div><dt className="font-semibold">Suggested capabilities</dt><dd>
          {files ? "Project file reads and approval-required file creation." : "No additional tools required for this draft."}
        </dd></div>
        <div><dt className="font-semibold">Permissions at creation</dt><dd>No file, Business Brain, or dependency-result grants.</dd></div>
      </dl>
      <AgentProfileForm businessId={businessId} proposal={proposal} onCreated={(agent) => {
        setAgentId(agent.id);
        void useLiveAgents.getState().ensure(businessId);
      }} />
    </> : <>
      <p role="status" className="text-caption">Agent created. Configure the model, budget and permissions before continuing.</p>
      <AgentModelSettings businessId={businessId} agentId={agentId} />
      <ResolvedCapabilities businessId={businessId} agentId={agentId} />
    </>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant={agentId ? "primary" : "outline"} onClick={onContinue}>Continue saved brief</Button>
      <Link href="/agents" className="text-caption font-semibold text-brand underline">Manage existing agents</Link>
    </div>
  </section>;
}
