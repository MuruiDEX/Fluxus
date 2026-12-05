"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ApiError, api } from "@/lib/api";
import { runtimeMode } from "@/lib/runtime-config";
import { Card, PrimaryButton } from "@/components/system/ui";
import { Input } from "@/components/system/controls";
import { FormField } from "@/components/system/form-field";

function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

function AccessForm() {
  const params = useSearchParams();
  const fragment = useSyncExternalStore(subscribe, () => window.location.hash, () => null);
  const link = new URLSearchParams(fragment?.slice(1));
  const verify = link.get("verify");
  const reset = link.get("reset");
  const recovering = params.get("mode") === "recovery";
  const completing = Boolean(verify || reset);
  const route = verify ? "verify-email" : reset ? "reset-password"
    : recovering ? "forgot-password" : "register";
  const title = verify ? "Verify email" : reset ? "Reset password"
    : recovering ? "Recover account" : "Create account";
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const body = completing
        ? { token: verify || reset, password, ...(verify ? { displayName } : {}) }
        : { email };
      const result = await api<{ message: string }>(`/api/v1/auth/${route}`, {
        method: "POST", body,
      });
      setMessage(result.message);
      setPassword("");
      if (completing) window.history.replaceState(null, "", window.location.pathname);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Request failed. Please try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <Card className="w-full max-w-sm space-y-4 p-6">
    <h1 className="text-heading-sm font-bold">{title}</h1>
    {message ? <p role="status" className="text-body-sm text-fg-muted">{message}</p>
      : <form className="flex flex-col gap-3" onSubmit={submit}>
        {!completing && <FormField id="access-email" label="Email" required>
          {(control) => <Input {...control} id="access-email" required type="email"
            autoComplete="email" maxLength={320} value={email}
            onChange={(event) => setEmail(event.target.value)} />}
        </FormField>}
        {verify && <FormField id="access-name" label="Display name" required>
          {(control) => <Input {...control} id="access-name" required autoComplete="name"
            maxLength={200} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />}
        </FormField>}
        {completing && <FormField id="access-password" label="New password" required>
          {(control) => <Input {...control} id="access-password" type="password" required
            minLength={12} maxLength={128} autoComplete="new-password"
            value={password} onChange={(event) => setPassword(event.target.value)} />}
        </FormField>}
        {error && <p role="alert" className="text-caption text-danger-fg">{error}</p>}
        <PrimaryButton type="submit" disabled={busy || fragment === null}>{busy ? "Working…" : completing ? title : "Send email"}</PrimaryButton>
      </form>}
    <Link href="/login" className="text-caption text-brand underline">Back to sign in</Link>
  </Card>;
}

export default function AccountAccessPage() {
  return <main className="flex min-h-screen items-center justify-center bg-canvas px-4">
    {runtimeMode === "demo" ? <Link href="/">Back to demo office</Link>
      : <Suspense fallback={<p role="status">Loading…</p>}><AccessForm /></Suspense>}
  </main>;
}
