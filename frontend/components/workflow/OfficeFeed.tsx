"use client";

import {
  createContext, useCallback, useContext, useEffect, useImperativeHandle, useMemo,
  useRef, useState, useSyncExternalStore, type RefObject,
} from "react";
import { apiOfficeObservations, type OfficeObservation } from "@/lib/api";
import { OfficeHistory } from "@/lib/live/office-history";
import type { WorkflowModel } from "@/lib/workflow";

interface Feed {
  business: string;
  project: string;
  history: OfficeHistory;
  refreshTask: RefObject<(() => void) | null>;
  revealNode: RefObject<((key: string) => void) | null>;
  showProject: RefObject<(() => void) | null>;
}
export const OfficeFeed = createContext<Feed | null>(null);

function useHistory(business: string, project: string | null, taskId?: string, generation?: number) {
  const history = useMemo(() => new OfficeHistory((cursor, signal) =>
    apiOfficeObservations(business, project!, signal, cursor, taskId, generation)), [business, project, taskId, generation]);
  useEffect(() => {
    if (project && !document.hidden) void history.refresh();
    return history.abort;
  }, [project, history]);
  return history;
}

export function useOfficeFeed(business: string, project: string | null) {
  const history = useHistory(business, project);
  const refreshTask = useRef<(() => void) | null>(null);
  const revealNode = useRef<((key: string) => void) | null>(null);
  const showProject = useRef<(() => void) | null>(null);
  const feed = useMemo(() => project ? {business, project, history, refreshTask, revealNode, showProject} : null,
    [business, project, history]);
  const refresh = useCallback(() => {
    if (!project || document.hidden) return;
    void history.refresh();
    refreshTask.current?.();
  }, [history, project]);
  return {feed, refresh};
}

const labels: Record<OfficeObservation["kind"], string> = {
  task_assignment: "Task assigned", model_invocation: "Model invocation", model_outcome: "Model outcome",
  tool_invocation: "Tool invocation", tool_outcome: "Tool outcome", agent_handoff: "Agent handoff",
  result_retrieved: "Result retrieved", approval_requested: "Approval requested", approval_decided: "Approval decided",
};
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

interface ListProps {
  model: WorkflowModel;
  taskId?: string;
  activeGeneration?: number;
  toolsOnly?: boolean;
  handoffsOnly?: boolean;
}

function HistoryList({model, taskId, toolsOnly, handoffsOnly, history, feed}: ListProps & {
  history: OfficeHistory; feed: Feed;
}) {
  const state = useSyncExternalStore(history.subscribe, history.snapshot, history.snapshot);
  const tasks = useMemo(() => new Map(model.tasks.map(view => [view.task.id, view])), [model.tasks]);
  const rows = useMemo(() => state.items.filter(item => (!toolsOnly || item.kind === "tool_invocation" || item.kind === "tool_outcome")
    && (!handoffsOnly || item.kind === "agent_handoff" || item.kind === "result_retrieved")), [state.items, toolsOnly, handoffsOnly]);
  const heading = taskId ? "Task history" : handoffsOnly ? "Recorded handoffs" : toolsOnly ? "Project tool history" : "Project history";
  return <section className="office-observations space-y-2" aria-label={heading}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-fg" tabIndex={-1} id={!taskId && !toolsOnly && !handoffsOnly ? "office-project-history" : undefined}>{heading}</h3>
      {taskId && <button className="text-brand underline" onClick={() => feed.showProject.current?.()}>View project history</button>}
    </div>
    <p className="text-caption text-fg-muted">{taskId ? tasks.get(taskId)?.task.title : model.goal.title} · Newest first · UTC</p>
    {state.refreshError && <div role="status">Execution history unavailable. {state.loaded && "Showing the last successful read. "}
      <button disabled={!!state.busy} onClick={history.refresh} className="text-brand underline">Retry refresh</button>
    </div>}
    {!state.loaded && !state.refreshError && <p role="status">Loading execution history…</p>}
    {state.loaded && !rows.length && <p>No matching execution records in the loaded history.</p>}
    {rows.length > 0 && <ol aria-label={heading + " events"} tabIndex={0}>
      {rows.map(item => {
        const task = tasks.get(item.taskId ?? "");
        const actor = task?.owner?.id === item.actorAgentId ? task?.owner?.name : item.actorAgentId;
        const timestamp = Date.parse(item.occurredAt);
        const ids = [...new Set([item.taskId, item.relatedTaskId].filter((id): id is string => !!id))];
        return <li key={item.id} data-event-id={item.id}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <strong>{item.toolName ?? item.model ?? labels[item.kind]}</strong>
            <time className="text-micro text-fg-muted" dateTime={item.occurredAt} title={item.occurredAt}>{Number.isNaN(timestamp) ? item.occurredAt : clock.format(timestamp)}</time>
          </div>
          <p>{[(item.toolName || item.model) && labels[item.kind], item.status, item.targetIntegration].filter(Boolean).join(" · ")}</p>
          <p>{[actor, item.recipientAgentId && `to ${item.recipientAgentId}`, item.generation != null && `Generation ${item.generation}`].filter(Boolean).join(" · ")}</p>
          {!ids.length && <span className="text-caption text-fg-muted">Project-level event</span>}
          {ids.map(id => {
            const related = tasks.get(id);
            const prefix = item.kind === "result_retrieved"
              ? id === item.relatedTaskId ? "Source result" : "Receiving task"
              : "";
            return related ? <button key={id} className="mr-2 text-brand underline"
              aria-label={prefix ? `${prefix} — ${related.task.title}, show in graph` : `Show ${related.task.title} in graph`}
              onClick={() => feed.revealNode.current?.(related.viewKey)}>
              {prefix && `${prefix} · `}{related.task.title}
            </button>
              : <span key={id} className="mr-2 text-fg-muted">{id} · task unavailable</span>;
          })}
        </li>;
      })}
    </ol>}
    {state.olderError && <p role="status">Older events could not be loaded.</p>}
    {state.nextCursor && <button type="button" className="office-tab" disabled={!!state.busy} onClick={history.older}>
      {state.busy === "older" ? "Loading older events…" : state.olderError ? "Retry older events" : "Load older events"}
    </button>}
    {state.loaded && <p className="text-micro text-fg-muted">{rows.length} shown · {state.nextCursor ? "Earlier records available" : "Beginning of available history"} · Partial execution coverage</p>}
  </section>;
}

function TaskHistory({feed, taskId, model, activeGeneration}: ListProps & {feed: Feed; taskId: string}) {
  const [selection, setSelection] = useState<{generation?: number; known: number[]}>({known: []});
  const {generation} = selection;
  const history = useHistory(feed.business, feed.project, taskId, generation);
  const state = useSyncExternalStore(history.subscribe, history.snapshot, history.snapshot);
  useImperativeHandle(feed.refreshTask, () => history.refresh, [history]);
  const recorded = state.attempts?.map(item => item.generation) ??
    (!state.loaded && !state.refreshError ? selection.known : []);
  const generations = new Set(recorded);
  if (activeGeneration !== undefined) generations.add(activeGeneration);
  if (generation !== undefined) generations.add(generation);
  const attempt = state.attempts?.find(item => item.generation === generation);
  return <>
    {generations.size > 0 && <label className="flex flex-wrap items-center gap-2 text-caption text-fg-muted">
      Execution attempt
      <select className="office-tab max-w-full" value={generation ?? ""}
        onChange={event => setSelection({generation: event.target.value ? Number(event.target.value) : undefined, known: recorded})}>
        <option value="">All history</option>
        {[...generations].sort((a, b) => b - a).map(n =>
          <option key={n} value={n}>Attempt {n}{n === activeGeneration ? " · active" : ""}</option>)}
      </select>
    </label>}
    {state.loaded && generations.size === 0 && <p className="text-caption text-fg-muted">Attempt details unavailable for this task.</p>}
    {generation !== undefined && state.loaded && <div className="space-y-1 text-caption text-fg-muted">
      {attempt?.admittedAt && <p>Admitted <time dateTime={attempt.admittedAt}>{clock.format(new Date(attempt.admittedAt))} UTC</time></p>}
      {attempt?.reservationStatus && <p>Budget reservation · {attempt.reservationStatus.replaceAll("_", " ")}</p>}
      <p>Confirmed cost · {attempt?.confirmedCost != null ? `${attempt.confirmedCost} ${attempt.currency}` : "Unavailable"}</p>
      <p className="font-semibold text-fg">{attempt?.terminalOutcome === "completed" ? "Attempt completed"
        : attempt?.terminalOutcome === "failed" ? "Attempt failed"
        : generation === activeGeneration ? "Attempt active" : "Outcome unavailable"}</p>
      {attempt?.failureCode && <p>Failure · {attempt.failureCode.replaceAll("_", " ")}</p>}
      {attempt?.completedAt && <p>Ended <time dateTime={attempt.completedAt}>{clock.format(new Date(attempt.completedAt))} UTC</time></p>}
      {attempt?.endReason && <p>{attempt.endReason === "lease_expired" ? "Recovered after lease expiry" : "Execution claim reverted"}</p>}
    </div>}
    <HistoryList model={model} taskId={taskId} history={history} feed={feed} />
  </>;
}

export function ObservationList(props: ListProps) {
  const feed = useContext(OfficeFeed);
  if (!feed) return <p className="text-caption text-fg-muted">Execution history requires a LIVE project.</p>;
  if (props.taskId) return <TaskHistory key={JSON.stringify([feed.business, feed.project, props.taskId])}
    feed={feed} {...props} taskId={props.taskId} />;
  return <HistoryList {...props} history={feed.history} feed={feed} />;
}
