"use client";

import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/system/controls";

type DesktopBridge = { openProjectWorkspace: (businessId: string, projectId: string) => Promise<boolean> };
const subscribe = () => () => {};
const desktopSurface = () => {
  if ((window as Window & { fluxusDesktop?: DesktopBridge }).fluxusDesktop) return "desktop";
  return navigator.userAgent.includes("Electron/") ? "menu" : "browser";
};
const serverSurface = () => null;

export function DesktopProjectWorkspace({ businessId, projectId }: { businessId: string; projectId: string }) {
  const surface = useSyncExternalStore(subscribe, desktopSurface, serverSurface);
  const [error, setError] = useState(false);
  async function open() {
    setError(false);
    const bridge = (window as Window & { fluxusDesktop?: DesktopBridge }).fluxusDesktop;
    try {
      if (!await bridge?.openProjectWorkspace(businessId, projectId)) setError(true);
    } catch {
      setError(true);
    }
  }
  if (!surface) return null;
  return <div className="space-y-2 rounded-control border border-line bg-surface-sunken p-3">
    <h4 className="text-caption font-semibold">Project workspace</h4>
    {surface === "desktop" ? <>
      <p className="text-caption text-fg-muted">Create or reopen this project’s managed folder. Agent access is set separately in Desktop.</p>
      <Button type="button" size="sm" variant="outline" onClick={() => void open()}>Open managed workspace</Button>
      {error && <p role="alert" className="text-caption text-danger-fg">Desktop could not open this workspace. Finish any pending local dialog and retry.</p>}
    </> : <p className="text-caption text-fg-muted">{surface === "menu"
      ? "Open Fluxus → Project workspace… to manage this project’s local files."
      : "Browser session. Open this project in Fluxus Desktop to create its managed folder and permit local agent operations."}</p>}
  </div>;
}
