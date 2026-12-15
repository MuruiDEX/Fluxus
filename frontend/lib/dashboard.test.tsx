import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentWorkflow } from "@/components/dashboard/AgentWorkflow";
import { RecentActivity, SystemOverview } from "@/components/dashboard/panels";
import { ActivityFeed } from "@/components/system/ActivityFeed";
import { agents, approvals, project, tasks } from "@/lib/data/seed-northstar";

const done = { ...tasks[0], status: "completed" as const };
const props = { mode: "live" as const, agents, project: { ...project, progress: 0 }, tasks: [done], approvals: [] };
const event = { id: "1", agentName: "Analyst", kind: "result" as const, at: "2025-01-01T00:00:00Z", text: "" };
const visible = (node: React.ReactNode) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Dashboard", () => {
  it("scopes stages, approvals and completion to the displayed project", () => {
    const text = visible(<AgentWorkflow {...props}
      tasks={[done, { ...tasks[1], status: "failed", projectId: "other" }, { ...done, businessId: "other" }]}
      approvals={[{ ...approvals[0], status: "pending", projectId: "other" }]} />);
    expect(text).toContain("Delivered 1 of 1 tasks complete 100%");
    expect(text).toContain("0 pending");
  });

  it("uses the completion fraction even for stale or empty projects", () => {
    expect(visible(<AgentWorkflow {...props} tasks={[done, { ...tasks[1], status: "working" }]} />))
      .toContain("1 of 2 tasks complete 50%");
    expect(visible(<AgentWorkflow {...props} project={{ ...project, progress: 100 }} tasks={[]} />))
      .toContain("No tasks yet");
  });

  it.each(["loading", "error"] as const)("does not report success during %s", (state) => {
    const text = visible(<AgentWorkflow {...props} state={state} />);
    expect(text).not.toMatch(/Delivered|0 pending/);
    expect(text).toContain(state === "error" ? "unavailable" : "Loading");
  });

  it("counts queued and failed work as open and available hires by status", () => {
    const text = visible(<SystemOverview spend={null} agentsState="ready" tasksState="ready"
      agents={[{ ...agents[0], hired: true, status: "available" }]}
      tasks={[done, { ...tasks[1], status: "failed" }, { ...tasks[2], status: "not_started" }]} approvals={[]} />);
    expect(text).toContain("1 hired · 1 available");
    expect(text).toContain("2 Open tasks");
  });

  it("shows only the summary in both feeds", () => {
    const events = [{ ...event, text: JSON.stringify({ type: "task_llm_result", summary: "Report ready", usage: "private" }) }];
    for (const feed of [<RecentActivity key="recent" events={events} />, <ActivityFeed key="full" events={events} />]) {
      expect(visible(feed)).toContain("Report ready");
      expect(visible(feed)).not.toMatch(/private|task_llm_result/);
    }
    expect(visible(<RecentActivity events={events} />)).toContain("1 Jan 2025");
  });

  it.each(['{"private":', '["private"]', '{"type":"task_llm_result","summary":"{private}"}', '{"summary":"private"}'])("hides unsupported payload %s", (text) => {
    expect(visible(<RecentActivity events={[{ ...event, text }]} />)).toContain("Activity recorded");
  });

  it("keeps plain text and condenses run transitions", () => {
    const id = "a".repeat(32);
    const text = visible(<RecentActivity events={[{ ...event, text: "Plan ready" },
      { ...event, id: "2", agentName: id, text: `Run ${id} idle → running (version 1) by ${id}. Authorizer: ${id} → ${id}.` }]} />);
    expect(text).toContain("Plan ready");
    expect(text).toContain("Run started");
    expect(text).not.toContain(id);
  });

  it("keeps audit details in history and shortens them on Home", () => {
    const id = "b".repeat(32);
    const events = [
      { ...event, text: `Brief ${id} finalized: 1 of 1 tasks completed, 0 learnings saved.` },
      { ...event, id: "2", text: `Task ${id} updated by Owner.` },
      { ...event, id: "3", text: "[Review] Draft ready" },
    ];
    const text = visible(<RecentActivity events={events} />);
    expect(text).toContain("Brief finalized · 1 of 1 tasks completed");
    expect(text).toContain("Task updated");
    expect(text).toContain("[Review] Draft ready");
    expect(text).not.toContain(id);
    expect(visible(<ActivityFeed events={events} />)).toContain(id);
  });
});
