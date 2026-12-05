"use client";

import { useRef, useState, type FormEvent } from "react";
import { ApiError, apiCreateBusiness, apiRevokeOtherSessions, apiUpdateAccountName } from "@/lib/api";
import { useSession } from "@/lib/store/auth";
import { Button, Input } from "@/components/system/controls";
import { FormField } from "@/components/system/form-field";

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

export function BusinessCreateForm() {
  const [name, setName] = useState("");
  const { run, busy, feedback } = useAccountAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const business = await apiCreateBusiness(name.trim());
      setName("");
      const session = useSession.getState();
      await session.refresh();
      if (!useSession.getState().selectBusiness(business.id)) {
        return "Business created. Refresh your session to open it.";
      }
      return "Business created and selected.";
    });
  }
  return <form onSubmit={submit} className="space-y-2 py-3">
    <FormField id="new-business-name" label="New business name" required>
      {(control) => <Input {...control} id="new-business-name" required maxLength={200}
        value={name} onChange={(event) => setName(event.target.value)} />}
    </FormField>
    <Button type="submit" variant="secondary" disabled={busy || !name.trim()}>
      {busy ? "Creating…" : "Create business"}
    </Button>
    {feedback}
  </form>;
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
