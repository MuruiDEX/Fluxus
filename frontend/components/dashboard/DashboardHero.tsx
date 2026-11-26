"use client";

import { memo, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, CirclePlay, Plus, Orbit } from "lucide-react";
import { FluxusOrbital } from "@/components/system/FluxusMark";
import { AgentStatusBadge } from "@/components/system/badges";
import { buttonClass } from "@/components/system/controls";
import type { Agent, Business, Project } from "@/lib/domain/types";
import type { DataState } from "./panels";
import { AskFluxus } from "./AskFluxus";

const OrbitalArtwork = memo(FluxusOrbital);

function IntelligenceCore({ agents, state }: { agents: Agent[]; state: DataState }) {
  const host = useRef<HTMLDivElement>(null);
  const [selectedId, select] = useState<string | null>(null);
  const nodes = agents.filter((agent) => agent.hired).slice(0, 3);
  const selected = nodes.find((agent) => agent.id === selectedId) ?? nodes[0];
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let visible = true;
    const sync = () => { element.dataset.paused = String(document.hidden || !visible); };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    sync();
    observer.observe(element);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return (
    <div ref={host} className="intelligence-core" role="group" aria-label="Fluxus Intelligence Core">
      <div className="intelligence-orbit-stage">
        <OrbitalArtwork className="intelligence-art" />
        {state === "ready" && nodes.map((agent) => (
          <button key={agent.id} type="button" className="intelligence-node"
            data-state={agent.status} aria-label={`Inspect ${agent.name}, ${agent.role}`}
            aria-pressed={agent.id === selected?.id} onClick={() => select(agent.id)}>
            <span aria-hidden="true">{agent.name.slice(0, 1)}</span>
          </button>
        ))}
      </div>
      <div className="intelligence-readout" aria-live="polite">
        {state === "ready" && selected ? (
          <>
            <Link href={`/agents/${encodeURIComponent(selected.id)}`} title={selected.role}>
              {selected.name}<ArrowUpRight aria-hidden="true" size={12} />
            </Link>
            <span className="intelligence-role">{selected.role}</span>
            <AgentStatusBadge status={selected.status} />
          </>
        ) : <span>{state === "error" ? "Agent status unavailable" : state === "ready" ? "No hired agents" : "Loading agents…"}</span>}
      </div>
    </div>
  );
}

export function DashboardHero({ business, agents, agentsState = "ready", mode, project }: {
  business: Business;
  agents: Agent[];
  agentsState?: DataState;
  mode: "demo" | "live";
  project: Project | null;
}) {
  return (
    <section className="dark intelligence-hero" aria-labelledby="dashboard-title">
      <div className="intelligence-stage">
        <div className="intelligence-copy">
          <p className="intelligence-eyebrow"><Orbit aria-hidden="true" size={15} /> Intelligence Core</p>
          <h1 id="dashboard-title">Welcome back,<br /><span>{business.ownerName}.</span></h1>
          <p className="intelligence-workspace">{business.name} <span>·</span> {mode === "live" ? "Live workspace" : "Demo workspace"}</p>
          <div className="intelligence-links">
            <Link href="/projects/new" className={buttonClass({ variant: "secondary", size: "sm", className: "rounded-full" })}>
              <Plus size={14} aria-hidden="true" /> Create Task
            </Link>
            <a href="#agent-workflow"><CirclePlay size={15} aria-hidden="true" /> How AI Office works</a>
          </div>
        </div>
        <IntelligenceCore agents={agents} state={agentsState} />
      </div>
      <AskFluxus mode={mode} business={business} project={project} />
    </section>
  );
}
