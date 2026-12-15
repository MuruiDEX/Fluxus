"use client";

import Link from "next/link";
import { Card } from "@/components/system/ui";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api, apiListAgents } from "@/lib/api";
import { Button, Input, Select } from "@/components/system/controls";
import { FormField } from "@/components/system/form-field";

const providers = { openrouter: "OpenRouter", openai_compat: "OpenAI", deepseek: "DeepSeek", custom_openai: "Custom OpenAI-compatible" } as const;
type ProviderKind = keyof typeof providers;
type ModelMetadata = {
  id: string; contextWindow?: number; maxOutputTokens?: number;
  inputModalities?: string[]; outputModalities?: string[];
};
type Provider = {
  id: string; kind: ProviderKind; name: string; model: string; enabled: boolean;
  endpoint: string; tariffProvider: string;
  tariff: { currency: string; inputPer1k: string; outputPer1k: string; cachedInputPer1k: string | null } | null;
};

export function ModelProviders({ businessId }: { businessId: string }) {
  const url = `/api/v1/businesses/${encodeURIComponent(businessId)}/providers`;
  const [rows, setRows] = useState<Provider[] | null>(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<ProviderKind>("openrouter");
  const [name, setName] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    void api<Provider[]>(url, { signal: abort.signal }).then(setRows).catch((cause: unknown) => {
      if (!abort.signal.aborted) setError(message(cause));
    });
    return () => abort.abort();
  }, [url, revision]);

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    void api<Provider>(url, { method: "POST", body: {
      kind, name, model, apiKey: key, ...(kind === "custom_openai" ? { baseUrl } : {}),
    } })
      .then((row) => {
        setRows((items) => [...(items ?? []), row]);
        setKey("");
        setName("");
        setModel("");
        setBaseUrl("");
      })
      .catch((cause: unknown) => setError(message(cause)))
      .finally(() => { pending.current = false; setBusy(false); });
  }

  return <div className="space-y-5 py-4">
    <p className="text-body-sm text-fg-muted">
      Configure hosted AI connections and check the available model IDs.
    </p>
    {error && <p role="alert" className="text-caption text-danger-fg">{error}</p>}
    {!rows && !error && <p role="status">Loading provider connections…</p>}
    {!rows && error && <Button variant="secondary" onClick={() => {
      setError("");
      setRevision((old) => old + 1);
    }}>Retry</Button>}
    {rows?.length === 0 && <p className="rounded-control border border-line bg-surface-sunken/40 p-4 text-caption text-fg-muted">No connections yet. Add a provider below to configure a model for this business.</p>}
    {rows?.map((row) => <ProviderRow key={row.id} row={row} url={`${url}/${row.id}`}
      update={(value) => setRows((items) => (items ?? [])
        .flatMap((item) => item.id === row.id ? value ? [value] : [] : [item]))} />)}
    {rows && <ProviderRouting key={businessId} rows={rows} url={url} businessId={businessId} />}
    {rows && <form onSubmit={connect} className="grid gap-4 rounded-control border border-line bg-surface-sunken/40 p-4 sm:grid-cols-2">
      <h3 className="text-body-sm font-semibold sm:col-span-2">Add a provider connection</h3>
      <FormField id="provider-kind" label="Provider" required>
        {(control) => <Select {...control} id="provider-kind" value={kind}
          onChange={(event) => {
            const selection = event.target.value;
            if (Object.hasOwn(providers, selection)) setKind(selection as ProviderKind);
          }}>
          {Object.entries(providers).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>}
      </FormField>
      {kind === "custom_openai" && <FormField id="provider-base" label="Operator-approved HTTPS endpoint" required>
        {(control) => <Input {...control} id="provider-base" required type="url" maxLength={300}
          value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />}
      </FormField>}
      <FormField id="provider-name" label="Connection name" required>
        {(control) => <Input {...control} id="provider-name" required maxLength={120}
          value={name} onChange={(event) => setName(event.target.value)} />}
      </FormField>
      <FormField id="provider-key" label="API key" required>
        {(control) => <Input {...control} id="provider-key" required type="password"
          autoComplete="off" maxLength={1024} value={key} onChange={(event) => setKey(event.target.value)} />}
      </FormField>
      <FormField id="provider-model" label="Model ID" required>
        {(control) => <Input {...control} id="provider-model" required maxLength={200}
          value={model} onChange={(event) => setModel(event.target.value)} />}
      </FormField>
      <Button type="submit" variant="secondary" disabled={busy}>{busy ? "Saving…" : "Save connection"}</Button>
    </form>}
  </div>;
}

function message(cause: unknown) {
  return cause instanceof ApiError ? cause.message : "The provider request failed.";
}

function ProviderRow({ row, url, update }: { row: Provider; url: string; update: (row: Provider | null) => void }) {
  const [model, setModel] = useState(row.model);
  const [catalog, setCatalog] = useState<string[]>([]);
  const [metadata, setMetadata] = useState<ModelMetadata[]>([]);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [confirm, setConfirm] = useState(false);
  const limits = metadata.find((item) => item.id === model);

  async function action(callback: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await callback();
    } catch (cause) {
      setError(message(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const [replacingKey, setReplacingKey] = useState(false);
  const [replacement, setReplacement] = useState("");
  async function patch(body: { model: string } | { enabled: boolean } | { apiKey: string }) {
    update(await api<Provider>(url, { method: "PATCH", body }));
    setFeedback("Connection updated.");
  }

  return <div className="space-y-3 rounded-control border border-line p-4">
    <h3 className="break-words text-body-sm font-semibold">{row.name} · {row.enabled ? "Enabled" : "Disabled"}</h3>
    <p className="break-all text-caption text-fg-muted">{providers[row.kind]} · {row.endpoint}</p>
    <p className="text-caption text-fg-muted">
      {row.tariff ? `Configured estimate per 1,000 tokens (${row.tariff.currency}): ${row.tariff.inputPer1k} input, ${row.tariff.outputPer1k} output${row.tariff.cachedInputPer1k ? `, ${row.tariff.cachedInputPer1k} cached input` : ""}.`
        : `Execution requires an operator tariff for ${row.tariffProvider} / ${row.model}.`}
    </p>
    <FormField id={`model-${row.id}`} label="Saved model ID">
      {(control) => <Input {...control} id={`model-${row.id}`} value={model}
        list={`catalog-${row.id}`} maxLength={200} onChange={(event) => setModel(event.target.value)} />}
    </FormField>
    {limits?.contextWindow && <p className="text-caption text-fg-muted">Context limit · {limits.contextWindow.toLocaleString()} tokens</p>}
    {limits?.maxOutputTokens && <p className="text-caption text-fg-muted">Output limit · {limits.maxOutputTokens.toLocaleString()} tokens</p>}
    {limits?.inputModalities && <p className="text-caption text-fg-muted">Provider model input · {limits.inputModalities.join(", ")}</p>}
    {limits?.outputModalities && <p className="text-caption text-fg-muted">Provider model output · {limits.outputModalities.join(", ")}</p>}
    <datalist id={`catalog-${row.id}`}>{catalog.map((id) => <option key={id} value={id} />)}</datalist>
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy || !model.trim() || model.trim() === row.model}
        onClick={() => void action(() => patch({ model: model.trim() }))}>Save model</Button>
      <Button variant="secondary" disabled={busy || !row.enabled} onClick={() => void action(async () => {
        const result = await api<{ models: string[]; metadata?: ModelMetadata[] }>(`${url}/models`, { method: "POST" });
        setCatalog(result.models);
        setMetadata(result.metadata ?? []);
        const status = row.kind === "custom_openai" ? "Gateway catalog reachable." : "Connection verified.";
        setFeedback(`${status} ${result.models.length} model IDs available.${result.models.length && !result.models.includes(row.model) ? " The saved model is absent from the catalog. Review its ID before running." : ""}`);
      })}>Test and discover models</Button>
      <Button variant="secondary" disabled={busy}
        onClick={() => void action(() => patch({ enabled: !row.enabled }))}>{row.enabled ? "Disable" : "Enable"}</Button>
      {confirm ? <>
        <Button variant="secondary" disabled={busy} onClick={() => void action(async () => {
          await api(url, { method: "DELETE" });
          update(null);
        })}>Confirm disconnect</Button>
        <Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
      </> : <Button variant="secondary" disabled={busy} onClick={() => setConfirm(true)}>Disconnect</Button>}
    </div>
    {replacingKey ? <form className="space-y-2 border-t border-line pt-3" onSubmit={(event) => {
      event.preventDefault();
      void action(async () => {
        await patch({ apiKey: replacement });
        setReplacement("");
        setReplacingKey(false);
      });
    }}>
      <FormField id={`replacement-${row.id}`} label="New API key">
        {(control) => <Input {...control} id={`replacement-${row.id}`} required type="password" autoComplete="off"
          maxLength={1024} value={replacement} onChange={(event) => setReplacement(event.target.value)} />}
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !replacement.trim()}>Replace key</Button>
        <Button variant="ghost" disabled={busy} onClick={() => { setReplacement(""); setReplacingKey(false); }}>Cancel</Button>
      </div>
    </form> : <Button variant="ghost" disabled={busy} onClick={() => setReplacingKey(true)}>Replace credentials</Button>}
    {error && <p role="alert" className="text-caption text-danger-fg">{error}</p>}
    {feedback && <p role="status" className="text-caption text-fg-muted">{feedback}</p>}
  </div>;
}


type Selection = { agentId: string | null; connectionId: string | null; model: string | null };

export function AgentModelSettings({ businessId, agentId }: { businessId: string; agentId: string }) {
  const url = `/api/v1/businesses/${encodeURIComponent(businessId)}/providers`;
  const [rows, setRows] = useState<Provider[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void api<Provider[]>(url, { signal: abort.signal }).then((result) => {
      if (!abort.signal.aborted) setRows(result);
    }).catch((cause: unknown) => { if (!abort.signal.aborted) setError(message(cause)); });
    return () => abort.abort();
  }, [url]);
  return <Card className="mt-3 p-4">
    <h2 className="mb-3 text-heading-sm font-semibold">Execution model</h2>
    {error ? <p role="alert" className="text-caption text-danger-fg">{error}</p>
      : rows ? <ProviderRouting rows={rows} url={url} businessId={businessId} fixedAgentId={agentId} />
      : <p role="status" className="text-caption text-fg-muted">Loading connections…</p>}
    {(!rows?.some((row) => row.enabled)) && <Link href="/settings#models" className="mt-3 inline-block text-caption font-semibold text-brand">Open Models &amp; Providers</Link>}
  </Card>;
}

function ProviderRouting({ rows, url, businessId, fixedAgentId }: {
  rows: Provider[]; url: string; businessId: string; fixedAgentId?: string;
}) {
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  const [routing, setRouting] = useState<{ routingEnabled: boolean; selections: Selection[] } | null>(null);
  const [agentId, setAgentId] = useState(fixedAgentId ?? "");
  const [connectionId, setConnectionId] = useState("");
  const [model, setModel] = useState("");
  const [catalog, setCatalog] = useState<{ connectionId: string; models: string[] } | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    void Promise.all([
      api<{ routingEnabled: boolean; selections: Selection[] }>(`${url}/selection`, { signal: abort.signal }),
      fixedAgentId ? Promise.resolve({ items: [] }) : apiListAgents(businessId, { limit: 200 }, { signal: abort.signal }),
    ]).then(([result, roster]) => {
      if (abort.signal.aborted) return;
      setRouting(result);
      setAgents(roster.items);
      const saved = result.selections.find((part) => part.agentId === (fixedAgentId ?? null));
      setConnectionId(saved?.connectionId ?? "");
      setModel(saved?.model ?? "");
    }).catch((cause: unknown) => {
      if (!abort.signal.aborted) setError(message(cause));
    });
    return () => abort.abort();
  }, [businessId, fixedAgentId, url]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const selection = await api<Selection>(`${url}/selection`, { method: "PUT", body: {
        agentId: agentId || null, connectionId: connectionId || null,
        model: agentId && connectionId ? model.trim() || null : null,
      } });
      setRouting((current) => current ? {
        ...current, selections: [
          ...current.selections.filter((item) => item.agentId !== selection.agentId), selection,
        ],
      } : current);
      setNotice(selection.agentId ? "Model routing saved."
        : selection.connectionId ? "Business default and Team Lead saved." : "Business default cleared.");
    } catch (cause) {
      setError(message(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <form onSubmit={submit} className="space-y-3 rounded-control border border-line p-3">
    <h3 className="text-body-sm font-semibold">Model routing</h3>
    {routing && !routing.routingEnabled && <p className="text-caption text-fg-muted">
      The server uses its deployment-wide provider. Saved routing takes effect when business model routing is enabled.
    </p>}
    {routing?.routingEnabled && !fixedAgentId && !agentId
      && !rows.some((row) => row.enabled
        && row.id === routing.selections.find((item) => item.agentId === null)?.connectionId)
      && <p className="text-caption text-fg-muted">
        This business has no active default. Select an enabled connection and save model routing
        to use it for Team Lead and agents that inherit the business default.
      </p>}
    {routing && <>
      {!fixedAgentId && <FormField id="routing-target" label="Route for">
        {(control) => <Select {...control} id="routing-target" value={agentId} disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            const selection = routing.selections.find((part) => (part.agentId ?? "") === next);
            setNotice("");
            setAgentId(next);
            setConnectionId(selection?.connectionId ?? "");
            setModel(selection?.model ?? "");
          }}>
          <option value="">Business default and Team Lead</option>
          {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </Select>}
      </FormField>
      }
      <FormField id="routing-provider" label="Connection">
        {(control) => <Select {...control} id="routing-provider" value={connectionId} disabled={busy}
          onChange={(event) => { setConnectionId(event.target.value); setModel(""); setCatalog(null); }}>
          <option value="">{agentId ? "Use business default" : "No default connection"}</option>
          {rows.map((row) => <option key={row.id} value={row.id} disabled={!row.enabled}>
            {row.name} · {row.model}
          </option>)}
          {connectionId && !rows.some((row) => row.id === connectionId)
            && <option value={connectionId} disabled>Disconnected connection</option>}
        </Select>}
      </FormField>
      {agentId && connectionId && <>
      <FormField id="routing-model" label="Agent model override">
        {(control) => <Input {...control} id="routing-model" maxLength={200} value={model}
          list="routing-catalog" placeholder="Use the connection model" onChange={(event) => setModel(event.target.value)} />}
      </FormField>
      <datalist id="routing-catalog">{catalog?.connectionId === connectionId && catalog.models.map((id) =>
        <option key={id} value={id} />)}</datalist>
      {catalog?.connectionId === connectionId && catalog.models.length > 0 &&
        <FormField id="routing-discovered-model" label="Discovered models">
          {(control) => <Select {...control} id="routing-discovered-model" disabled={busy}
            value={catalog.models.includes(model) ? model : ""}
            onChange={(event) => setModel(event.target.value)}>
            <option value="">Choose a discovered model or use the connection model</option>
            {catalog.models.map((id) => <option key={id} value={id}>{id}</option>)}
          </Select>}
        </FormField>}
      <Button type="button" variant="secondary" disabled={busy || !rows.some((row) => row.id === connectionId && row.enabled)}
        onClick={async () => {
          if (pending.current) return;
          pending.current = true;
          setBusy(true);
          setError("");
          setNotice("");
          try {
            const result = await api<{ models: string[] }>(`${url}/${connectionId}/models`, { method: "POST" });
            setCatalog({ connectionId, models: result.models });
            setNotice(result.models.length ? "Model choices loaded." : "The connection returned no model IDs.");
          } catch (cause) { setError(message(cause)); }
          finally { pending.current = false; setBusy(false); }
        }}>Discover models for this agent</Button>
      </>}
      <Button type="submit" variant="primary" disabled={busy || !routing.routingEnabled
        || Boolean(connectionId && !rows.some((row) => row.enabled && row.id === connectionId))}>Save model routing</Button>
    </>}
    {error && <p role="alert" className="text-caption text-danger-fg">{error}</p>}
    {notice && <p role="status" className="text-caption text-fg-muted">{notice}</p>}
  </form>;
}
