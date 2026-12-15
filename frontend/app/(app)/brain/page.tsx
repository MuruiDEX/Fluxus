"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { BrainCreateButton } from "@/components/system/BrainCreate";
import { Badge } from "@/components/system/badges";
import { GhostButton, LiveBadge, PageHeader } from "@/components/system/ui";
import { areaClass, Field, FormError, inputClass, SaveFooter, WriteModal } from "@/components/system/WriteModal";
import { apiDeleteBrain, apiPatchBrain, type BrainCreateInput, type BrainSource } from "@/lib/api";
import type { BrainEntry } from "@/lib/domain/types";
import { runtimeMode } from "@/lib/runtime-config";
import { useSession } from "@/lib/store/auth";
import { useBrain, useBusiness } from "@/lib/store/app";
import { isLiveContext, useLiveBrain } from "@/lib/store/live";

const categories = ["company", "audience", "model", "brand", "goals", "decisions", "knowledge", "results"] as const;
const pageSize = 24;
type KnowledgeInput = BrainCreateInput & Pick<BrainEntry, "category" | "body">;

type Editor = { kind: "edit"; entry?: BrainEntry } | { kind: "delete"; entry: BrainEntry };

export default function BrainPage() {
  const { status, currentBusinessId } = useSession();
  const demoBusinessId = useBusiness((s) => s.currentBusinessId);
  if (runtimeMode === "demo") return <Library key={demoBusinessId} businessId={demoBusinessId} demo />;
  if (!isLiveContext(status, currentBusinessId)) {
    return <p role="status">Select a business to open its Business Brain.</p>;
  }
  return <Library key={currentBusinessId} businessId={currentBusinessId} />;
}

function Library({ businessId, demo = false }: { businessId: string; demo?: boolean }) {
  const live = useLiveBrain();
  const samples = useBrain((s) => s.entries);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<BrainEntry["category"] | "">("");
  const [source, setSource] = useState<BrainSource | "">("");
  const [offset, setOffset] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const { load, reset } = live;
  const scope = useMemo(() => ({
    businessId, category: category || undefined, sourceType: source || undefined,
    q: query.trim() || undefined, limit: pageSize, offset,
  }), [businessId, category, source, query, offset]);

  useEffect(() => {
    if (demo) return;
    const timer = window.setTimeout(() => void load(scope), 180);
    return () => { window.clearTimeout(timer); reset(); };
  }, [demo, load, reset, scope]);

  const entries = demo ? samples.filter((entry) =>
    entry.businessId === businessId && (!category || entry.category === category)
    && (!source || entry.sourceType === source)
    && [entry.title, entry.body].some((text) => text.toLowerCase().includes(query.trim().toLowerCase()))
  ) : live.scope === scope ? live.entries : [];
  const loading = !demo && (live.scope !== scope || live.status === "loading");
  const error = !demo && live.scope === scope ? live.error : null;

  async function save(input?: KnowledgeInput) {
    if (!editor) return;
    const entry = editor.entry;
    if (demo) {
      useBrain.setState(({ entries }) => {
        if (!input) return { entries: entries.filter((item) => item.id !== entry?.id) };
        const updated = {
          ...entry, ...input, businessId, id: entry?.id ?? crypto.randomUUID(),
          sourceType: entry ? entry.sourceType : "manual" as const, updatedLabel: "Just now",
        };
        return { entries: entry ? entries.map((item) => item.id === entry.id ? updated : item) : [updated, ...entries] };
      });
    } else if (entry) {
      if (input) await apiPatchBrain(businessId, entry.id, input);
      else await apiDeleteBrain(businessId, entry.id);
      const latest = useLiveBrain.getState().scope;
      if (latest?.businessId === businessId) {
        if (!input && latest.offset && useLiveBrain.getState().entries.length === 1) {
          setOffset(Math.max(0, latest.offset - pageSize));
        } else {
          void load(latest);
        }
      }
    }
    setEditor(null);
  }

  return (
    <>
      <PageHeader title="Business Brain"
        sub={demo ? "Explore synthetic knowledge. Changes last for this demo session." : "Company knowledge and learnings from completed projects."}
        badge={demo ? <Badge tone="neutral">Demo</Badge> : <LiveBadge />}
        actions={demo ? <GhostButton onClick={() => setEditor({ kind: "edit" })}><Plus size={16} /> Add knowledge</GhostButton>
          : <BrainCreateButton businessId={businessId} />} />
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <input className={inputClass} aria-label="Search knowledge" placeholder="Search knowledge…"
          maxLength={200} value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} />
        <select className={inputClass} aria-label="Category" value={category}
          onChange={(event) => { setCategory(event.target.value as typeof category); setOffset(0); }}>
          <option value="">All categories</option>
          {categories.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
        <select className={inputClass} aria-label="Source" value={source}
          onChange={(event) => { setSource(event.target.value as typeof source); setOffset(0); }}>
          <option value="">All sources</option>
          <option value="manual">Manual</option>
          <option value="project_learning">Project learning</option>
        </select>
      </div>
      <section aria-label="Knowledge entries" className="rounded-card border border-line bg-surface">
        {loading ? <p role="status" className="p-5 text-fg-muted">Loading knowledge…</p>
          : error ? <div role="alert" className="p-5"><p>{error}</p><GhostButton onClick={() => void load(scope)}>Retry</GhostButton></div>
          : entries.length === 0 ? <div className="space-y-2 p-5">
            <h2 className="text-heading-sm font-semibold">{query || category || source ? "No matching knowledge" : "Your knowledge library is empty"}</h2>
            {query || category || source
              ? <GhostButton onClick={() => { setQuery(""); setCategory(""); setSource(""); setOffset(0); }}>Clear filters</GhostButton>
              : <p className="text-caption text-fg-muted">Add a decision, reference or operating guideline. Learnings saved from completed projects appear here with their source.</p>}
          </div>
          : entries.map((entry) => (
            <details key={entry.id} className="border-b border-line last:border-b-0">
              <summary className="cursor-pointer px-4 py-3 focus-visible:outline-brand sm:px-5">
                <span className="break-words font-semibold">{entry.title}</span>
                <span className="mt-1 flex flex-wrap items-center gap-2 text-caption text-fg-muted">
                  <Badge tone="brand" size="xs">{entry.category}</Badge>
                  {entry.sourceType === "manual" ? "Manual" : entry.sourceType === "project_learning" ? "Project learning" : demo ? "Sample" : "Source unrecorded"}
                </span>
              </summary>
              <div className="space-y-3 px-4 pb-4 sm:px-5">
                {entry.sourceProjectId && entry.sourceProjectTitle && (
                  <Link className="break-words text-caption text-brand underline"
                    href={`/projects/${encodeURIComponent(entry.sourceProjectId)}`}>{entry.sourceProjectTitle}</Link>
                )}
                <p className="whitespace-pre-wrap break-words text-body-sm text-fg-muted">{entry.body}</p>
                <div className="flex flex-wrap gap-2">
                  <GhostButton onClick={() => setEditor({ kind: "edit", entry })}>Edit</GhostButton>
                  <GhostButton onClick={() => setEditor({ kind: "delete", entry })}>Delete</GhostButton>
                </div>
              </div>
            </details>
          ))}
      </section>
      {!demo && !loading && !error && (offset > 0 || offset + pageSize < live.total) && (
        <nav aria-label="Knowledge pages" className="flex flex-wrap gap-2">
          <GhostButton disabled={!offset} onClick={() => setOffset(offset - pageSize)}>Previous</GhostButton>
          <GhostButton disabled={offset + pageSize >= live.total} onClick={() => setOffset(offset + pageSize)}>Next</GhostButton>
        </nav>
      )}
      {editor && <KnowledgeEditor editor={editor} close={() => setEditor(null)} save={save} />}
    </>
  );
}

function KnowledgeEditor({ editor, close, save }: {
  editor: Editor; close: () => void; save: (input?: KnowledgeInput) => Promise<void>;
}) {
  const [title, setTitle] = useState(editor.entry?.title ?? "");
  const [body, setBody] = useState(editor.entry?.body ?? "");
  const [category, setCategory] = useState<BrainEntry["category"]>(editor.entry?.category ?? "knowledge");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const deleting = editor.kind === "delete";

  async function submit() {
    if (pending.current) return;
    if (!deleting && !title.trim()) { setError("Enter a title."); return; }
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await save(deleting ? undefined : { title: title.trim(), body, category });
    } catch {
      setError(deleting ? "Could not delete the entry. Try again." : "Could not save the entry. Try again.");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const phase = saving ? "saving" : "idle";
  return <WriteModal title={deleting ? "Delete knowledge" : editor.entry ? "Edit knowledge" : "Add knowledge"}
    dirty={!deleting && (title !== (editor.entry?.title ?? "") || body !== (editor.entry?.body ?? "") || category !== (editor.entry?.category ?? "knowledge"))}
    phase={phase} onClose={close} onSubmit={submit}
    footer={<SaveFooter phase={phase} saveLabel={deleting ? "Delete entry" : "Save knowledge"} onSave={submit} onClose={close} />}>
    {deleting ? <p className="break-words">Delete “{editor.entry?.title}” from Business Brain?</p> : <>
      <Field label="Category"><select className={inputClass} value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
        {categories.map((value) => <option key={value}>{value}</option>)}
      </select></Field>
      <Field label="Title"><input className={inputClass} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label="Memory"><textarea className={areaClass} value={body} rows={6} onChange={(e) => setBody(e.target.value)} /></Field>
    </>}
    <FormError message={error} />
  </WriteModal>;
}
