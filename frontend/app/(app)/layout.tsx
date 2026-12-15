import { Suspense } from "react";
import { AuthGate } from "@/components/system/AuthGate";
import { CommandBar } from "@/components/system/CommandBar";
import { DevEngineHook } from "@/components/system/DevEngineHook";
import { PageTransition } from "@/components/system/motion";
import { Sidebar } from "@/components/system/Sidebar";
import { TopBar } from "@/components/system/TopBar";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flux-shell flex h-dvh overflow-hidden">
      <Sidebar />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar />
        <Suspense>
          <AuthGate>
            <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-6 pt-3 sm:px-5 lg:px-7 lg:pt-4">
              <PageTransition className="mx-auto max-w-(--flux-page-max)">{children}</PageTransition>
            </main>
          </AuthGate>
        </Suspense>
      </div>
      <CommandBar />
      <DevEngineHook />
    </div>
  );
}
