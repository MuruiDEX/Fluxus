"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUp, MessageSquare, Pencil, Square } from "lucide-react";
import { api, apiResponse, ApiError, apiGetProjectWorkflow, apiListAgents, apiListBrain, apiListTasks } from "@/lib/api";
import { reportFiles } from "@/lib/report-files";
import { readTurn } from "@/lib/conversation-stream";
import { ConversationMarkdown } from "./ConversationMarkdown";
import { LocalFiles, ReviewAgent, useLocalAttachment, type Offer } from "./ConversationTools";
import { useLiveAgents } from "@/lib/store/live";
import { Button, Input, Select, Textarea } from "@/components/system/controls";

export type BusinessProposal = {
  name: string; industry: string; context: string; team: string[]; workspace: string;
};
type Context = {
  instructions?: string;
  industry?: string; businessType?: string; importIntent?: string;
  brainIds?: string[]; taskIds?: string[]; agentIds?: string[]; files?: string[];
};
type Thread = {
  version: number; context: Context; proposal: BusinessProposal | null;
  messages: { role: "user" | "assistant"; text: string; model?: string;
    agent?: Offer; createdAgentId?: string; attachmentName?: string }[];
};
type Choice = { id: string; title: string };
type ProviderOption = { id: string; name: string; model: string; enabled: boolean };
type Route = { connectionId?: string; model?: string };

export function ConversationPanel({
  businessId, projectId, architect = false, seed = "", onPlan, onProposal,
  stream, templates, planning = false, blocked = false, question, questionOptions, onReply,
}: {
  businessId: string; projectId?: string; architect?: boolean; seed?: string;
  onPlan?: (goal: string, version: number, route: Route) => void;
  onProposal?: (proposal: BusinessProposal) => void;
  stream?: ReactNode;
  templates?: readonly (readonly [string, string])[];
  planning?: boolean;
  blocked?: boolean;
  question?: string;
  questionOptions?: string[];
  onReply?: (text: string) => Promise<boolean>;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const {file, setFile} = useLocalAttachment(businessId, projectId);
  const [staffing, setStaffing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const last = thread?.messages.at(-1);
  const [draft, setDraft] = useState(seed);
  const [context, setContext] = useState<Context>({});
  const [fileLabels, setFileLabels] = useState("");
  const [artifacts, setArtifacts] = useState<ReturnType<typeof reportFiles>>([]);
  const [contextState, setContextState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const files = [...new Set(fileLabels.split("\n").map((item) => item.trim()).filter(Boolean))];
  const invalidFiles = files.length > 5 || files.some((path) => path.length > 240);
  const [loadVersion, reload] = useState(0);
  const [mode, setMode] = useState<"ask" | "plan" | "agent">(seed ? "plan" : "ask");
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState("");
  const [editing, setEditing] = useState(false);
  const [retry, setRetry] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const active = useRef<AbortController | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const latestReply = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [error, setError] = useState<string | ApiError>("");
  const contextPanel = useRef<HTMLDetailsElement>(null);
  const providerSelect = useRef<HTMLSelectElement>(null);
  const providerError = error instanceof ApiError && error.code.startsWith("provider_");
  const flight = useRef(false);
  const [agents, setAgents] = useState<Choice[]>([]);
  const [knowledge, setKnowledge] = useState<Choice[]>([]);
  const [results, setResults] = useState<Choice[]>([]);
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [connectionId, setConnection] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const catalogId = useId();
  const base = `/api/v1/businesses/${encodeURIComponent(businessId)}`;
  const path = `${base}/conversation?${new URLSearchParams({
    ...(architect ? { architect: "true" } : {}),
    ...(projectId ? { projectId } : {}),
  })}`;

  useEffect(() => {
    const panel = history.current;
    const reply = latestReply.current;
    if (!panel || !reply || !follow.current || architect || question) return;
    // Project reports follow the dialogue and may be taller than the viewport.
    // Keep the reply in view without scrolling the entire page past the composer.
    panel.scrollTop += reply.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom + 20;
  }, [thread, partial, busy, architect, question]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api<Thread>(path, { signal }).then(
      (data) => {
        if (signal.aborted) return;
        setThread(data);
        setUncertain(false);
        setRetry(false);
        setContext(data.context);
        setFileLabels(data.context.files?.join("\n") ?? "");
        setError("");
      },
      (cause: unknown) => {
        if (!signal.aborted) setError(cause instanceof ApiError ? cause.message : "Could not load conversation.");
      },
    );
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, [path, loadVersion]);

  async function openContext() {
    if (contextState === "loading") return;
    setContextState("loading");
    const choices = { limit: 50 };
    const [models, roster, entries, tasks, workflow] = await Promise.allSettled([
      api<ProviderOption[]>(`${base}/providers`),
      architect ? null : apiListAgents(businessId, choices),
      architect ? null : apiListBrain(businessId, choices),
      projectId ? apiListTasks(businessId, projectId, choices) : null,
      projectId ? apiGetProjectWorkflow(businessId, projectId) : null,
    ]);
    setContextState([models, roster, entries, tasks, workflow].some((item) => item.status === "rejected")
      ? "error" : "ready");
    if (projectId) {
      setArtifacts(workflow.status === "fulfilled" && workflow.value ? reportFiles(projectId, workflow.value) : []);
    }
    if (models.status === "fulfilled") setProviders(models.value.filter((item) => item.enabled));
    if (roster.status === "fulfilled" && roster.value) {
      setAgents(roster.value.items.filter((item) => item.hired)
        .map((item) => ({ id: item.id, title: item.name })));
    }
    if (entries.status === "fulfilled" && entries.value) setKnowledge(entries.value.items);
    if (tasks.status === "fulfilled" && tasks.value) {
      setResults(tasks.value.items.filter((item) => item.status === "completed"));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!thread || !draft.trim() || flight.current || blocked || uncertain || invalidFiles || (mode === "agent" && !question)) return;
    flight.current = true;
    if (contextPanel.current) contextPanel.current.open = false;
    follow.current = true;
    setRetry(false);
    setBusy(true);
    setError("");
    try {
      if (question && onReply) {
        if (await onReply(draft.trim())) setDraft("");
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      const response = await apiResponse(path, {
        method: "POST",
        signal: controller.signal,
        body: {
          stream: !architect && !staffing,
          proposeAgent: staffing,
          attachment: file,
          expectedVersion: thread.version, text: draft.trim(), mode: mode === "plan" ? "plan" : "ask",
          context: projectId ? { ...context, files } : context,
          connectionId: connectionId || undefined,
          model: connectionId ? model.trim() || undefined : undefined,
        },
      });
      const data: Thread = response.body && response.headers.get("content-type")?.includes("application/x-ndjson")
        ? await readTurn<Thread>(response.body, (part) => setPartial((value) => value + part))
        : await response.json();
      if (controller.signal.aborted) return;
      setThread(data);
      setContext(data.context);
      setFile((current) => current === file ? undefined : current);
      setStaffing(false);
      setFileLabels(data.context.files?.join("\n") ?? "");
      setEditing(false);
      setDraft("");
    } catch (cause) {
      const stopped = active.current?.signal.aborted;
      if (stopped || !(cause instanceof ApiError) || !cause.status || cause.code === "turn_unknown") {
        setUncertain(true);
        setError(`${stopped ? "Generation stopped." : "Connection interrupted."} Usage may still be charged. Refresh history before sending again.`);
      } else {
        setError(cause);
        setRetry(cause.status !== 409 && cause.status !== 401 && cause.status !== 403);
      }
    } finally {
      active.current = null;
      setPartial("");
      flight.current = false;
      setBusy(false);
    }
  }

  async function discoverModels() {
    if (!connectionId || discovering) return;
    setDiscovering(true);
    setError("");
    try {
      const result = await api<{ models: string[] }>(
        `${base}/providers/${encodeURIComponent(connectionId)}/models`, { method: "POST" },
      );
      setModels(result.models);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause : "Could not discover models.");
    } finally {
      setDiscovering(false);
    }
  }

  const goal = thread?.messages.findLast((message) => message.role === "user")?.text;
  const canDraft = mode === "plan" && goal && thread && onPlan && !planning;
  const selectedAgents = context.agentIds ?? [];
  const agentNames = selectedAgents.map((id) => agents.find((agent) => agent.id === id)?.title);
  const contextChanged = Boolean(thread && (
    file || JSON.stringify(context) !== JSON.stringify(thread.context)
    || fileLabels !== (thread.context.files?.join("\n") ?? "")
  ));
  const options = (key: "brainIds" | "taskIds" | "agentIds", label: string, items: Choice[], limit: number) => (
    <fieldset className="space-y-2">
      <legend className="text-caption font-semibold">{label}</legend>
      {!items.length && <p className="text-caption text-fg-muted">No available references in this view.</p>}
      <div className="max-h-28 space-y-1 overflow-auto">
        {items.map((item) => {
          const ids = context[key] ?? [];
          return <label className="flex items-center gap-2 text-caption" key={item.id}>
            <input type="checkbox" checked={ids.includes(item.id)}
              disabled={busy || (!ids.includes(item.id) && ids.length >= limit)}
              onChange={(event) => setContext({
                ...context, [key]: event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id),
              })} />
            {item.title}
          </label>;
        })}
      </div>
    </fieldset>
  );
  return <section aria-label={architect ? "Business Architect" : "Ask Fluxus"}
    className={`flux-panel mx-auto mb-4 flex w-full max-w-4xl min-w-0 flex-col overflow-hidden rounded-card border border-line bg-surface ${architect ? "" : "min-h-96 max-h-[calc(100dvh-8.5rem)]"}`}>
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-6">
      <h2 className="flex items-center gap-2 text-heading-sm font-semibold">
        <MessageSquare size={17} aria-hidden /> {architect ? "Business Architect" : "Ask Fluxus"}
      </h2>
      {!architect && <div className="flex flex-wrap items-center gap-2 text-caption">
        {projectId && <LocalFiles businessId={businessId} projectId={projectId} />}
        <label className="flex items-center gap-2">
          <span className="sr-only">Conversation mode</span>
          <Select aria-label="Conversation mode" value={mode} disabled={busy || blocked || !!question || confirming}
            onChange={(event) => setMode(event.target.value as typeof mode)}>
            <option value="ask">ASK</option>
            <option value="plan">PLAN</option>
            <option value="agent" disabled={!projectId}>AGENT</option>
          </Select>
        </label>
      </div>}
    </header>
    <div className={`space-y-4 px-4 py-5 sm:px-6 ${architect ? "min-h-40" : "min-h-0 flex-1 overflow-y-auto overscroll-contain"}`}
      ref={history} onScroll={({ currentTarget: el }) => {
        const reply = latestReply.current;
        if (!reply) return;
        const bottom = reply.getBoundingClientRect().bottom;
        const panel = el.getBoundingClientRect();
        follow.current = bottom >= panel.top && bottom <= panel.bottom + 50;
      }}
      role="region" aria-label="Conversation history" tabIndex={architect ? undefined : 0}>
      {thread?.messages.map((message, index) => <div key={index}
        ref={!busy && index === thread.messages.length - 1 ? latestReply : undefined}
        className={`max-w-[92%] rounded-control px-3 py-2 ${message.role === "user" ? "ml-auto bg-brand/10" : "bg-surface-sunken"}`}>
        <p className="text-label font-semibold text-fg-muted">
          {message.role === "user" ? "You" : architect ? "Business Architect" : "Team Lead"}
          {message.model && ` · ${message.model}`}
        </p>
        {message.role === "assistant" ? <ConversationMarkdown text={message.text} /> : <>
          <p className="whitespace-pre-wrap break-words text-body-sm">{message.text}</p>
          {message.attachmentName && <p className="break-all text-caption text-fg-muted">Attached once · {message.attachmentName}</p>}
          {!question && mode !== "agent" && <button type="button"
            className="mt-1 inline-flex items-center gap-1 text-caption text-fg-muted hover:text-fg disabled:opacity-50"
            disabled={busy || blocked || !!draft || uncertain}
            onClick={() => {
              setEditing(true);
              setRetry(false);
              setDraft(message.text);
              composer.current?.focus();
            }}><Pencil size={12} /> Edit &amp; resend</button>}
        </>}
      </div>)}
      {last?.agent && !last.createdAgentId && thread && <ReviewAgent key={thread.version}
        businessId={businessId} offer={last.agent} route={connectionId} model={model}
        disabled={busy || blocked || confirming || uncertain || contextChanged || !!draft.trim()}
        confirm={async (config) => {
          if (flight.current) return;
          flight.current = true;
          setConfirming(true);
          try {
            const url = base + "/conversation/confirm-agent" + (projectId ? "?projectId="+encodeURIComponent(projectId) : "");
            const saved = await api<Thread>(url, {method:"POST", body:{...config,version:thread.version,confirmed:true}});
            setThread(saved);
            setContext(saved.context);
            setMode("plan");
            void useLiveAgents.getState().ensure(businessId);
          } finally {
            setConfirming(false);
            flight.current = false;
          }
        }} />}
      {last?.createdAgentId && <p role="status" className="text-caption font-semibold text-fg">
        {last.agent?.name} created and selected. Continue with your original request.
      </p>}
      {busy && !question && <div ref={latestReply} className="space-y-2">
        <p className="ml-auto max-w-[92%] whitespace-pre-wrap break-words rounded-control bg-brand/10 px-3 py-2 text-body-sm">{draft}</p>
        <p role="status" className="text-caption text-fg-muted">{partial ? "Receiving reply…" : "Waiting for reply…"}</p>
        {partial && <p className="whitespace-pre-wrap break-words text-body-sm">{partial}</p>}
      </div>}
      {thread && !thread.messages.length && !planning && <p className="max-w-prose text-body-sm text-fg-muted">
        {architect ? "Describe the business you want to build or bring into Fluxus."
          : "Talk through a goal, then use PLAN when you are ready to prepare work."}
      </p>}
      {canDraft && <Button type="button" variant="outline" size="sm"
        disabled={busy || blocked || confirming || uncertain || contextChanged || !!draft.trim()}
        onClick={() => onPlan(goal, thread.version, {
          connectionId: connectionId || undefined, model: connectionId ? model.trim() || undefined : undefined,
        })}>Draft brief from conversation</Button>}
      {canDraft && (draft.trim() || contextChanged) && <p className="text-caption text-fg-muted">
        {draft.trim() ? "Send your message before drafting a brief, or clear it to use the last message."
          : "Send a message to apply the updated context."}
      </p>}
      {stream}
      {mode === "agent" && <p className="text-caption text-fg-muted">Review the plan and use the execution controls to start work.</p>}
      {thread?.proposal && onProposal && <div className="space-y-2 rounded-control border border-line p-3">
        <h3 className="font-semibold">Proposed business · {thread.proposal.name}</h3>
        <p className="whitespace-pre-wrap break-words text-caption">{thread.proposal.context}</p>
        <p className="text-caption">Proposed team · {thread.proposal.team.join(", ") || "Discuss roles with the Architect"}</p>
        <p className="text-caption">Workspace · {thread.proposal.workspace}</p>
        <Button type="button" variant="outline" onClick={() => onProposal(thread.proposal!)}>Edit proposal</Button>
      </div>}
    </div>
    <div className="shrink-0 space-y-2 border-t border-line bg-surface-sunken/30 p-3 sm:px-6">
    <details ref={contextPanel} onToggle={(event) => { if (event.currentTarget.open) void openContext(); }}
      className="rounded-control border border-line px-3 py-2">
      <summary className="cursor-pointer break-words text-caption font-semibold">
        Context · {providers.find((item) => item.id === connectionId)?.name ?? "Business default"}{model && ` · ${model}`}
        {selectedAgents.length > 0 && <> · {selectedAgents.length} {selectedAgents.length === 1 ? "agent" : "agents"}
          {agentNames.every(Boolean) && ` · ${agentNames.join(", ")}`}
        </>}
        {!!context.brainIds?.length && ` · Brain (${context.brainIds.length})`}
        {!!context.taskIds?.length && ` · Results (${context.taskIds.length})`}
        {!!files.length && ` · Files (${files.length})`}
        {context.instructions?.trim() && " · Instructions"}
      </summary>
      {contextState === "loading" && <p role="status" className="text-caption">Loading context…</p>}
      {contextState === "error" && <p role="alert" className="text-caption">Some references could not load.{" "}
        <button type="button" className="underline" onClick={() => void openContext()}>Reload context</button></p>}
      <div className="mt-3 grid max-h-[24dvh] gap-3 overflow-y-auto sm:grid-cols-2">
        <label className="space-y-1 text-caption">Provider route
          <Select ref={providerSelect} value={connectionId} disabled={busy || discovering} onChange={(event) => {
            setConnection(event.target.value);
            setModel("");
            setModels([]);
          }}>
            <option value="">Business default</option>
            {providers.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
          </Select>
        </label>
        {connectionId && <div className="space-y-2">
          <label className="block space-y-1 text-caption">Model ID
            <Input value={model} list={catalogId} maxLength={200} disabled={busy}
              placeholder="Connection default" onChange={(event) => setModel(event.target.value)} />
            <datalist id={catalogId}>{models.map((item) => <option key={item} value={item} />)}</datalist>
          </label>
          <Button type="button" variant="outline" size="sm" disabled={busy || discovering}
            onClick={() => void discoverModels()}>Discover models</Button>
        </div>}
        {architect ? <>{(["industry", "businessType", "importIntent"] as const).map((key) =>
          <label className="space-y-1 text-caption" key={key}>
            {key === "industry" ? "Industry" : key === "businessType" ? "Business type" : "Existing business and import intent"}
            <Input value={context[key] ?? ""} disabled={busy}
              maxLength={key === "industry" ? 120 : key === "businessType" ? 80 : 240}
              onChange={(event) => setContext({ ...context, [key]: event.target.value })} />
          </label>)}</> : <>
          {options("agentIds", "Agents for the plan", agents, 5)}
          {options("brainIds", "Business Brain references", knowledge, 3)}
          <label className="space-y-1 text-caption">Business instructions for this conversation
            <Textarea rows={2} maxLength={600} disabled={busy} value={context.instructions ?? ""}
              placeholder="Use metric units. Flag any assumptions."
              onChange={(event) => setContext({ ...context, instructions: event.target.value })} />
            <span className="text-fg-muted">{context.instructions?.length ?? 0}/600 · Saved with the next message</span>
          </label>
          {projectId && <>
            {options("taskIds", "Completed task results", results, 3)}
            {!!artifacts.length && <fieldset className="space-y-2 text-caption">
              <legend className="font-semibold">Files from project reports</legend>
              {artifacts.map(({ label, revision, bytes }) => <label key={label} className="flex items-start gap-2">
                <input type="checkbox" checked={files.includes(label)}
                  disabled={busy || (files.length >= 5 && !files.includes(label))}
                  onChange={(event) => setFileLabels((event.target.checked ?
                    [...files, label] : files.filter((path) => path !== label)).join("\n"))} />
                <span className="break-all">{label}
                  <span className="block text-fg-muted">{bytes} B · SHA-256 {revision.slice(0, 12)}</span>
                </span>
              </label>)}
            </fieldset>}
            <label className="space-y-1 text-caption">Managed file references, one path per line
              <Textarea value={fileLabels} disabled={busy} rows={2}
                maxLength={1204} onChange={(event) => setFileLabels(event.target.value)} />
              <span className="block text-fg-muted">{files.length}/5 · Only paths are shared. Select a completed task to include its summary.</span>
            </label>
          </>}
          <button type="button" className="justify-self-start text-caption underline" disabled={busy}
            onClick={() => { setContext({}); setFileLabels(""); }}>Clear selected context</button>
        </>}
      </div>
    </details>
    {invalidFiles && <p role="alert" className="text-caption text-danger-fg">Use up to 5 paths of 240 characters each.</p>}
    {!architect && !planning && !question && mode !== "agent" && templates && <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Project templates">
      {templates.map(([name, prompt]) => <Button key={name} type="button" size="sm" variant="outline"
        className="shrink-0" disabled={busy || blocked} onClick={() => {
          setDraft([draft.trim(), prompt].filter(Boolean).join("\n\n").slice(0, 2000));
          setMode("plan");
        }}>{name}</Button>)}
    </div>}
    {!!questionOptions?.length && <div className="flex flex-wrap gap-2" aria-label="Suggested replies">
      {questionOptions.map((option) => <Button key={option} size="sm" variant="outline" type="button"
        disabled={busy || blocked} onClick={() => setDraft(option)}>{option}</Button>)}
    </div>}
    {(mode !== "agent" || question) && <form onSubmit={(event) => void submit(event)} className="space-y-2">
      {file && !question && <p className="break-all text-caption">
        Send once · {file.path.join("/")} · {file.text.length} characters of file content{" "}
        <button type="button" disabled={busy} className="underline" onClick={()=>setFile(undefined)}>Remove file</button>
      </p>}
      {editing && !busy && <p className="text-caption text-fg-muted">Edits send a new message. Earlier turns stay in history.{" "}
        <button type="button" className="underline" onClick={() => { setEditing(false); setDraft(""); setRetry(false); }}>Cancel edit</button>
      </p>}
      <Textarea ref={composer} aria-label="Message to Fluxus" rows={2} maxLength={2000} value={busy && !question ? "" : draft}
        placeholder={question ? "Reply to the Team Lead…" : architect ? "What do you want this business to do?" : "What should your team help with?"}
        disabled={!thread || busy || blocked} onChange={(event) => { setDraft(event.target.value); setRetry(false); }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <div className="flex items-center justify-end gap-3">
        {!question && !architect && <label className="mr-auto flex items-center gap-2 text-caption">
          <input type="checkbox" checked={staffing} disabled={busy || blocked || confirming}
            onChange={(e)=>setStaffing(e.target.checked)}/>Ask Team Lead to propose an agent
        </label>}
        {busy && !question && !architect
          ? <Button type="button" variant="outline" onClick={() => active.current?.abort()}>
              <Square size={14} /> Stop generation
            </Button>
          : <Button type="submit" disabled={!thread || !draft.trim() || busy || confirming || blocked || uncertain || invalidFiles} loading={busy}>
              <ArrowUp size={15} /> {retry && !providerError ? "Retry" : editing ? "Send revision" : "Send"}
            </Button>}
      </div>
    </form>}
    {error && <div role="alert" className="text-caption text-danger-fg">
      <p>{typeof error === "string" ? error : error.message}</p>
      {providerError ? <div className="mt-1 flex flex-wrap gap-3">
        <button type="button" className="font-semibold underline" onClick={() => {
          if (contextPanel.current) contextPanel.current.open = true;
          providerSelect.current?.focus();
        }}>Choose provider</button>
        <Link className="underline" href="/settings#models">Models &amp; Providers</Link>
      </div> : <button type="button" className="underline" onClick={() => reload((version) => version + 1)}>Refresh</button>}
    </div>}
    </div>
  </section>;
}
