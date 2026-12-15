"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { ApiError, api, apiCreateBusiness, apiGetBusiness, apiRevokeOtherSessions, apiUpdateAccountName } from "@/lib/api";
import { useSession } from "@/lib/store/auth";
import { Button, Input, Textarea, buttonClass } from "@/components/system/controls";
import { FormField } from "@/components/system/form-field";
import { ConversationPanel, type BusinessProposal } from "@/components/system/ConversationPanel";

function useAccountAction() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  async function run(action: () => Promise<string>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      setNotice(await action());
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "The request failed. Please try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const feedback = error ? <p role="alert" className="text-caption text-danger-fg">{error}</p>
    : <p role="status" className="text-caption text-fg-muted">{notice}</p>;
  return { run, busy, feedback };
}

export function AccountNameForm({ currentName }: { currentName: string }) {
  const [name, setName] = useState(currentName);
  const { run, busy, feedback } = useAccountAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const user = await apiUpdateAccountName(name.trim());
      useSession.setState((state) => state.user?.id === user.id ? { user } : state);
      return "Display name saved.";
    });
  }
  return <form onSubmit={submit} className="space-y-2 py-3">
    <FormField id="account-display-name" label="Display name" required>
      {(control) => <Input {...control} id="account-display-name" required maxLength={200}
        value={name} onChange={(event) => setName(event.target.value)} />}
    </FormField>
    <Button type="submit" variant="secondary" disabled={busy || !name.trim() || name.trim() === currentName}>
      {busy ? "Saving…" : "Save display name"}
    </Button>
    {feedback}
  </form>;
}

const businessFields = [
  ["description", "Business description"],
  ["offer", "Products or services"],
  ["customers", "Target customers"],
  ["goals", "Business goals"],
  ["instructions", "Instructions for your AI team"],
] as const;

export function BusinessProfileEditor({ businessId }: { businessId: string }) {
  const { run, busy, feedback } = useAccountAction();
  const [draft, setDraft] = useState<{ name: string; industry: string; context: string } | null>(null);
  const [opened, setOpened] = useState(false);
  return <div className="space-y-3 border-t border-line py-4">
    {!opened && <Button variant="secondary" disabled={busy} onClick={() => void run(async () => {
      const business = await apiGetBusiness(businessId);
      if (business.context == null) return "Only a business owner can edit this profile.";
      setDraft({ name: business.name, industry: business.industry, context: business.context });
      setOpened(true);
      return "";
    })}>{busy ? "Loading profile…" : "Edit business profile"}</Button>}
    {opened && draft && <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        await api(`/api/v1/businesses/${encodeURIComponent(businessId)}`, { method: "PATCH", body: draft });
        setOpened(false);
        return "Business profile saved. Future plans and agent requests use the updated context.";
      });
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="business-profile-name" label="Business name" required>
          {(control) => <Input {...control} id="business-profile-name" required maxLength={200}
            value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />}
        </FormField>
        <FormField id="business-profile-industry" label="Industry">
          {(control) => <Input {...control} id="business-profile-industry" maxLength={120}
            value={draft.industry} onChange={(event) => setDraft({ ...draft, industry: event.target.value })} />}
        </FormField>
      </div>
      <FormField id="business-profile-context" label="Business context"
        description="Describe the business, products, services, goals and instructions for your AI team.">
        {(control) => <Textarea {...control} id="business-profile-context" rows={7} maxLength={2000}
          value={draft.context} onChange={(event) => setDraft({ ...draft, context: event.target.value })} />}
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !draft.name.trim()}>Save business profile</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setOpened(false)}>Cancel</Button>
      </div>
    </form>}
    {feedback}
  </div>;
}

export function BusinessCreateForm() {
  const sponsor = useSession((state) => state.currentBusinessId);
  const [proposal, setProposal] = useState<BusinessProposal | null>(null);
  const [showArchitect, setShowArchitect] = useState(true);
  const [step, setStep] = useState<"closed" | "details" | "review" | "done">("closed");
  const [name, setName] = useState("");
  const [industry, setIndustry] = useState("");
  const [details, setDetails] = useState<Record<string, string>>({});
  const { run, busy, feedback } = useAccountAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    if (step === "details") {
      setStep("review");
      return;
    }
    if (step !== "review") return;
    void run(async () => {
      const context = businessFields.flatMap(([id, label]) =>
        details[id]?.trim() ? [label + ": " + details[id].trim()] : [],
      ).join("\n").slice(0, 2000);
      const business = await apiCreateBusiness({ name: name.trim(), industry: industry.trim(), context });
      setStep("done");
      await useSession.getState().refresh();
      return useSession.getState().selectBusiness(business.id)
        ? "Business created and selected."
        : "Business created. Refresh your session to open it.";
    });
  }

  if (step === "closed") return <div className="border-t border-line py-4">
    <Button variant="secondary" onClick={() => setStep("details")}>Create a business</Button>
  </div>;

  if (step === "done") return <div className="space-y-3 border-t border-line py-4">
    <h3 className="text-body-sm font-semibold">{name}</h3>
    {feedback}
    <div className="flex flex-wrap gap-2">
      <Link href="/settings#models" className={buttonClass({ variant: "primary" })}>Configure AI</Link>
      <Link href="/agents" className={buttonClass({ variant: "secondary" })}>Choose agents</Link>
      <Link href="/projects/new" className={buttonClass({ variant: "ghost" })}>Create a project</Link>
    </div>
  </div>;

  const editor = <form onSubmit={submit} className="space-y-5 rounded-card border border-line p-4">
    <header>
      <p className="text-label font-semibold text-brand">{step === "details" ? "1 of 2 · Business profile" : "2 of 2 · Review"}</p>
      <h3 className="mt-1 text-heading-sm font-semibold">{step === "details" ? "Create your business" : name}</h3>
      <p className="mt-1 text-caption text-fg-muted">Only a name is required. Your profile gives Team Lead and this business’s agents context for their work.</p>
    </header>
    {step === "details" ? <>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="new-business-name" label="Business name" required>
          {(control) => <Input {...control} id="new-business-name" required maxLength={200} value={name}
            onChange={(event) => setName(event.target.value)} />}
        </FormField>
        <FormField id="new-business-industry" label="Industry">
          {(control) => <Input {...control} id="new-business-industry" maxLength={120} value={industry}
            onChange={(event) => setIndustry(event.target.value)} />}
        </FormField>
      </div>
      <details className="rounded-control border border-line bg-surface-sunken/40 p-4">
        <summary className="cursor-pointer text-body-sm font-medium">Add optional business context</summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {businessFields.map(([id, label]) => <FormField key={id} id={`business-${id}`} label={label}>
            {(control) => <Textarea {...control} id={`business-${id}`} maxLength={id === "description" ? 2000 : 350} value={details[id] ?? ""}
              onChange={(event) => setDetails({ ...details, [id]: event.target.value })} />}
          </FormField>)}
        </div>
      </details>
    </> : <div className="space-y-4 rounded-control border border-line bg-surface-sunken/40 p-4">
      <dl className="grid gap-3 sm:grid-cols-2">
        {(industry ? [["Industry", industry], ...businessFields.map(([id, label]) => [label, details[id]])]
          : businessFields.map(([id, label]) => [label, details[id]])).map(([label, value]) =>
          value?.trim() ? <div key={label} className="min-w-0"><dt className="text-label font-semibold">{label}</dt>
            <dd className="break-words text-caption text-fg-muted">{value}</dd></div> : null)}
      </dl>
      <p className="text-caption text-fg-muted">Desktop creates a managed folder for each project inside your Windows profile.</p>
      {proposal && <div className="text-caption text-fg-muted">
        <p>Suggested team · {proposal.team.join(", ")}</p>
        <p>Workspace proposal · {proposal.workspace}</p>
        <p>Configure the suggested roles in Agents after confirming the business.</p>
      </div>}
    </div>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={busy || !name.trim()}>
        {busy ? "Creating…" : step === "details" ? "Review business" : "Create business"}
      </Button>
      <Button type="button" variant="ghost" disabled={busy}
        onClick={() => {
          if (step === "review") setStep("details");
          else if (proposal) setProposal(null);
          else setStep("closed");
        }}>
        {step === "review" ? "Back" : "Cancel"}
      </Button>
    </div>
    {feedback}
    </form>;
  return <div className="space-y-4 border-t border-line py-5">
    {sponsor && showArchitect ? <>
      <ConversationPanel key={sponsor} businessId={sponsor} architect blocked={!!proposal}
        stream={proposal ? editor : undefined}
        onProposal={proposal ? undefined : (value) => {
          setProposal(value);
          setName(value.name);
          setIndustry(value.industry);
          setDetails({ description: value.context });
        }} />
      {!proposal && <Button variant="ghost" onClick={() => {
        setName(""); setIndustry(""); setDetails({}); setShowArchitect(false);
      }}>Create manually</Button>}
    </> : <>
      {!sponsor && <p className="text-caption text-fg-muted">
        Create your first business, then connect a provider to use Business Architect.
      </p>}
      {sponsor && <Button variant="ghost" onClick={() => {
        setStep("details"); setShowArchitect(true);
      }}>Use Business Architect</Button>}
      {editor}
    </>}
  </div>;
}

export function OtherSessionsAction() {
  const { run, busy, feedback } = useAccountAction();
  const [confirm, setConfirm] = useState(false);
  return <div className="space-y-2 py-3">
    <p className="text-caption font-semibold">Other sessions</p>
    <p className="text-label text-fg-muted">Sign out your other browsers and devices. This session stays active.</p>
    {confirm ? <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy} onClick={() => void run(async () => {
        const result = await apiRevokeOtherSessions();
        setConfirm(false);
        return result.revoked === 0 ? "No other active sessions." : `Signed out ${result.revoked} other session(s).`;
      })}>Confirm sign-out</Button>
      <Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
    </div> : <Button variant="secondary" onClick={() => setConfirm(true)}>Sign out other sessions</Button>}
    {feedback}
  </div>;
}
