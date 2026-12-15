"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Cpu } from "lucide-react";
import { useSession } from "@/lib/store/auth";
import { runtimeMode } from "@/lib/runtime-config";
import { Card, GhostButton, PrimaryButton } from "@/components/system/ui";
import { Input } from "@/components/system/controls";
import { FormField } from "@/components/system/form-field";

export default function LoginPage() {
  const router = useRouter();
  const { login, refresh, error, sessionError } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (runtimeMode !== "live") return;
    // This page sits outside AuthGate, so nothing else resolves the session
    // here. Without this the submit button stayed disabled forever and an
    // existing session was never detected.
    void refresh().then(() => {
      if (useSession.getState().status === "authenticated") router.replace("/");
    });
  }, [refresh, router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (await login(email.trim(), password)) router.push("/");
    } finally {
      setBusy(false);
    }
  }

  if (runtimeMode === "demo") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-mist-50 px-4 dark:bg-night-950">
        <Card className="w-full max-w-sm p-6">
          <div className="mb-1 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500 to-cyan-500 text-white">
              <Cpu className="h-4 w-4" />
            </span>
            <span className="text-[15px] font-bold tracking-wide">FLUXUS</span>
          </div>
          <h1 className="mt-3 text-[18px] font-bold">Demo mode</h1>
          <p className="mt-0.5 text-[13px] text-ink-500 dark:text-slate-400">
            This deployment is running the simulated Northstar business. All figures are fictional
            and no backend is contacted.
          </p>
          <GhostButton className="mt-4 w-full justify-center" onClick={() => router.push("/")}>
            Enter demo office
          </GhostButton>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-mist-50 px-4 dark:bg-night-950">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-1 flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500 to-cyan-500 text-white">
            <Cpu className="h-4 w-4" />
          </span>
          <span className="text-[15px] font-bold tracking-wide">FLUXUS</span>
        </div>
        <h1 className="mt-3 text-[18px] font-bold">Log in</h1>
        <p className="mt-0.5 text-[13px] text-ink-500 dark:text-slate-400">
          Sign in to your business workspace.
        </p>
        <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
          <FormField id="login-email" label="Email" required>
            {(control) => (
              <Input
                id="login-email"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                {...control}
              />
            )}
          </FormField>
          <FormField id="login-password" label="Password" required>
            {(control) => (
              <Input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                {...control}
              />
            )}
          </FormField>
          {(error || sessionError) && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[12.5px] text-red-600 dark:bg-red-500/10 dark:text-red-300">
              {error ?? sessionError}
            </p>
          )}
          <PrimaryButton type="submit" disabled={busy} className="justify-center">
            {busy ? "Signing in…" : "Log in"}
          </PrimaryButton>
        </form>
        <div className="mt-4 flex flex-wrap gap-3 text-caption text-brand">
          <Link href="/account-access" className="underline">Create account</Link>
          <Link href="/account-access?mode=recovery" className="underline">Forgot password?</Link>
        </div>
      </Card>
    </div>
  );
}
