"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUp, ArrowUpRight, Loader2, Sparkles } from "lucide-react";
import { useLiveIntake } from "@/lib/store/intake";
import { clampGoal } from "@/lib/intake-goal";
import { newProjectHref } from "@/lib/new-project";
import type { Business, Project } from "@/lib/domain/types";

export function AskFluxus({ mode, business, project }: {
  mode: "demo" | "live"; business: Business; project: Project | null;
}) {
  const router = useRouter();
  const input = useRef<HTMLTextAreaElement>(null);
  const locked = useRef(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [opening, navigate] = useTransition();
  const record = useLiveIntake((s) => mode === "live" ? s.records[business.id] : undefined);
  const brief = record?.brief;
  const busy = opening || ["asking", "submitting", "planning"].includes(record?.phase ?? "");
  const [submitted, setSubmitted] = useState(false);
  const response = submitted && record?.phase === "answering" && brief?.businessId === business.id ? brief : null;
  const message = error || (submitted && record?.phase === "error" ? record.message : "");
  const prompts = [
    { label: "Plan a launch", text: `Plan a launch campaign for ${business.name}.` },
    project ? { label: "Plan next steps", text: `Help me plan the next steps for ${project.title}.` }
      : { label: "Find opportunities", text: `Identify growth opportunities for ${business.name}.` },
  ];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current || busy || response) return;
    if (!draft.trim()) {
      setError("Enter a goal for your Team Lead.");
      input.current?.focus();
      return;
    }
    setError("");
    if (mode === "demo") {
      navigate(() => router.push(newProjectHref(draft)));
      return;
    }
    locked.current = true;
    setSubmitted(true);
    try {
      await useLiveIntake.getState().start(business.id, draft.trim());
    } finally {
      locked.current = false;
    }
  }

  function edit(value: string) {
    setDraft(clampGoal(value));
    setSubmitted(false);
    setError("");
  }

  return (
    <form className="intelligence-ask" onSubmit={submit} aria-labelledby="ask-fluxus-label">
      <div className="intelligence-ask-header">
        <label id="ask-fluxus-label" htmlFor="ask-fluxus-goal"><Sparkles size={16} aria-hidden="true" /> Ask Fluxus</label>
        <span>{mode === "live" ? "Team Lead" : "Demo Team Lead"}</span>
      </div>
      <div className="intelligence-field">
        <textarea id="ask-fluxus-goal" rows={2} ref={input} value={draft} readOnly={busy}
          placeholder="What should your team work on?"
          aria-describedby={message ? "ask-fluxus-feedback" : undefined}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }} />
        <button type="submit" disabled={busy || Boolean(response)} aria-label="Send goal to Team Lead"
          aria-keyshortcuts="Control+Enter Meta+Enter" title="Send goal (Ctrl or ⌘ + Enter)">
          {busy ? <Loader2 size={18} className="animate-spin motion-reduce:animate-none" /> : <ArrowUp size={19} />}
        </button>
      </div>
      <div className="intelligence-suggestions">
        {prompts.map((prompt) => <button key={prompt.label} type="button" disabled={busy}
          onClick={() => { edit(prompt.text); input.current?.focus(); }}>{prompt.label}<ArrowUpRight size={12} aria-hidden="true" /></button>)}
        {brief && !response && <Link href={`/projects/new?brief=${encodeURIComponent(brief.id)}`}>Continue brief <ArrowUpRight size={12} /></Link>}
      </div>
      {message && <p id="ask-fluxus-feedback" className="mt-2 text-caption text-danger-fg" role="alert">{message}</p>}
      <div role="status" className="text-body-sm text-fg-muted">
        {busy && <p className="mt-2">{opening ? "Opening demo intake…" : "Contacting the Team Lead…"}</p>}
        {response && <div className="intelligence-response">
          <p>{response.questions[0]?.text ?? "Your brief is ready."}</p>
          <Link href={`/projects/new?brief=${encodeURIComponent(response.id)}`}>Continue brief <ArrowUpRight size={13} /></Link>
        </div>}
      </div>
    </form>
  );
}
