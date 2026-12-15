"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ApiError, api, type ApiAgent } from "@/lib/api";
import type { Agent } from "@/lib/domain/types";
import { Button, Input, Select, Textarea } from "@/components/system/controls";
import { FormField } from "@/components/system/form-field";
import { Card } from "@/components/system/ui";

const templates: Record<string, string> = {
  "Team Lead": "Clarify the brief, coordinate handoffs and synthesize decisions.",
  Developer: "Plan software work, explain technical constraints and propose implementation steps.",
  Analyst: "Analyze supplied data, show calculations and explain limitations.",
  Researcher: "Compare evidence and report findings with the available sources.",
  Designer: "Develop design recommendations and define review criteria.",
  "Marketing Specialist": "Plan campaign positioning, channels and measurement.",
  "Content Creator": "Draft content tailored to the audience and brief.",
  Reviewer: "Check results against the brief and call out unsupported claims.",
};

export type AgentDraft = { name: string; role: string; instructions: string };

export function AgentProfileForm({ businessId, agent, onSaved, proposal, onCreated }: {
  businessId: string; agent?: Agent; onSaved?: () => Promise<unknown>;
  proposal?: AgentDraft; onCreated?: (agent: ApiAgent) => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"new" | "edit" | "copy" | null>(proposal ? "new" : null);
  const [name, setName] = useState(proposal?.name ?? "");
  const [role, setRole] = useState(proposal?.role ?? "");
  const [instructions, setInstructions] = useState(proposal?.instructions ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  function open(next: "new" | "edit" | "copy") {
    setError("");
    setName(agent ? next === "copy" ? `${agent.name.slice(0, 193)} copy` : agent.name : proposal?.name ?? "");
    setRole(agent?.role ?? proposal?.role ?? "");
    setInstructions(agent?.responsibilities.join("\n") ?? proposal?.instructions ?? "");
    setMode(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !name.trim() || !role.trim()) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const base = `/api/v1/businesses/${encodeURIComponent(businessId)}/agents`;
    const editId = mode === "edit" && agent ? encodeURIComponent(agent.id) : null;
    try {
      const saved = await api<ApiAgent>(editId ? `${base}/${editId}` : base, {
        method: editId ? "PATCH" : "POST",
        body: { name: name.trim(), role: role.trim(), instructions: instructions.trim() },
      });
      setMode(null);
      if (editId) await onSaved?.();
      else if (onCreated) onCreated(saved);
      else router.push(`/agents/${encodeURIComponent(saved.id)}`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not save the agent. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!mode) return <div className="my-3 flex flex-wrap gap-2">
    {agent ? <>
      <Button variant="secondary" onClick={() => open("edit")}>Edit profile</Button>
      <Button variant="ghost" onClick={() => open("copy")}>Duplicate profile</Button>
    </> : <Button onClick={() => open("new")}>Create agent</Button>}
  </div>;

  return <Card className="my-3 p-4 sm:p-5">
    <form className="space-y-4" onSubmit={submit}>
      <h2 className="text-heading-sm font-semibold">{mode === "edit" ? "Edit agent profile" : "Create an agent"}</h2>
      {mode === "new" && <FormField id="agent-template" label="Start with a role">
        {(control) => <Select {...control} id="agent-template" defaultValue="" onChange={(event) => {
          const template = event.target.value;
          setRole(template);
          setInstructions(templates[template] ?? "");
        }}>
          <option value="">Custom agent</option>
          {Object.keys(templates).map((key) => <option key={key}>{key}</option>)}
        </Select>}
      </FormField>}
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="agent-profile-name" label="Agent name" required>
          {(control) => <Input {...control} id="agent-profile-name" required maxLength={200}
            value={name} onChange={(event) => setName(event.target.value)} />}
        </FormField>
        <FormField id="agent-profile-role" label="Role" required>
          {(control) => <Input {...control} id="agent-profile-role" required maxLength={200}
            value={role} onChange={(event) => setRole(event.target.value)} />}
        </FormField>
      </div>
      <FormField id="agent-profile-instructions" label="Responsibilities and instructions"
        description={mode === "edit" ? "Instructions apply to future execution requests."
          : "New agents use the business default model. Configure a model and grant file access after saving."}>
        {(control) => <Textarea {...control} id="agent-profile-instructions" maxLength={2000}
          value={instructions} onChange={(event) => setInstructions(event.target.value)} />}
      </FormField>
      {error && <p role="alert" className="text-caption text-danger-fg">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !name.trim() || !role.trim()}>
          {busy ? "Saving…" : mode === "edit" ? "Save profile" : "Create agent"}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setMode(null)}>Cancel</Button>
      </div>
    </form>
  </Card>;
}
