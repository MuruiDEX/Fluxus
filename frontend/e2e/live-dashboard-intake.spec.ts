import { expect, test as browserTest } from "@playwright/test";
import { _electron } from "playwright";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const installed = process.env.FLUXUS_INSTALLED_TEST_EXE;
const test = installed ? browserTest.extend({
  page: async ({ baseURL }, providePage) => {
    const profile = await mkdtemp(join(tmpdir(), "fluxus-installed-chat-"));
    const app = await _electron.launch({ executablePath: installed, args: ["--user-data-dir=" + profile] });
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState("domcontentloaded");
      expect(new URL(page.url()).origin).toBe(baseURL);
      expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
      expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(profile);
      await providePage(page);
    } finally {
      await app.close();
    }
  },
}) : browserTest;

test.beforeEach(async ({ page }) => {
  // Exercise the LIVE bundle and its actual stores without a paid provider call.
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/me")) {
      return route.fulfill({ json: {
        user: { id: "owner", email: "owner@example.test", displayName: "Owner" },
        businesses: ["studio"], csrf_token: "test-token",
      } });
    }
    if (path.endsWith("/businesses/studio")) {
      return route.fulfill({ json: {
        id: "studio", name: "Studio", ownerName: "Owner", metrics: {}, revenueSeries: [], healthBreakdown: [],
      } });
    }
    return route.fulfill({ json: { items: [], limit: 100, offset: 0, total: 0, contract: "1" } });
  });
});

test("Ask Fluxus keeps the current goal and route through provider recovery", async ({ page }) => {
  const goal = "Plan a spring launch.";
  const messages = [{ role: "user", text: "Review winter results" }, { role: "assistant", text: "Ready." }];
  const turns: unknown[] = [];
  const briefs: unknown[] = [];
  await page.route("**/businesses/studio/providers", (route) => route.fulfill({ json: [
    { id: "local", name: "Studio AI", model: "studio/model", enabled: true },
  ] }));
  await page.route("**/businesses/studio/agents?*limit=50*", (route) => route.fulfill({ json: {
    items: [{ id: "analyst", name: "Cohort Analyst", hired: true }], total: 1,
  } }));
  await page.route("**/businesses/studio/conversation*", (route) => {
    if (route.request().method() === "POST") {
      turns.push(route.request().postDataJSON());
      if (turns.length === 1) return route.fulfill({ status: 503, json: {
        error: { code: "provider_not_configured", message: "No default provider assigned." },
      } });
      messages.push({ role: "user", text: goal }, { role: "assistant", text: "Let's plan." });
    }
    return route.fulfill({ json: { version: messages.length / 2, context: { agentIds: ["analyst"] }, messages } });
  });
  await page.route("**/businesses/studio/briefs", (route) => {
    briefs.push(route.request().postDataJSON());
    return route.fulfill({ status: 422, json: { error: { code: "validation_error", message: "Please narrow the goal." } } });
  });
  await page.goto(installed ? new URL("/", page.url()).href : "/");
  await expect(page.getByText("No tasks yet. Create a task to give the AI team work.")).toBeVisible();
  const input = page.getByRole("textbox", { name: "Ask Fluxus" });
  await input.fill(goal);
  await input.press("Control+Enter");
  const composer = page.getByRole("textbox", { name: "Message to Fluxus" });
  const draft = page.getByRole("button", { name: "Draft brief from conversation" });
  await expect(composer).toHaveValue(goal);
  await expect(draft).toBeVisible();
  await expect(draft).toBeDisabled();
  const context = page.locator("summary").filter({ hasText: "Context ·" });
  await expect(context).toContainText("1 agent");
  await composer.press("Control+Enter");
  await expect(page.getByText("No default provider assigned.", { exact: false }).first()).toBeVisible();
  await expect(composer).toHaveValue(goal);
  await page.screenshot({ path: test.info().outputPath("provider-recovery.png") });
  await page.getByRole("button", { name: "Choose provider" }).click();
  await expect(page.getByLabel("Provider route")).toBeFocused();
  await page.getByLabel("Provider route").selectOption("local");
  await context.click();
  await expect(context).toContainText("Cohort Analyst");
  expect(turns).toHaveLength(1);
  await composer.press("Control+Enter");
  await expect(composer).toHaveValue("");
  expect(turns).toHaveLength(2);
  expect(turns[1]).toMatchObject({ text: goal, connectionId: "local", expectedVersion: 1 });
  await draft.click();
  await expect(page.getByText("Please narrow the goal.", { exact: false }).first()).toBeVisible();
  await composer.fill("Change the audience");
  await expect(draft).toBeDisabled();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
  expect(briefs).toHaveLength(1);
  expect(briefs[0]).toMatchObject({ goal, conversationVersion: 2, connectionId: "local" });
});

test("Team Lead preserves drafts on stop and retries revisions with selected context", async ({ page }) => {
  const messages = [
    { role: "user", text: "Compare the cohorts" },
    { role: "assistant", text: "## Findings\n\n- **Check** sample size\n\n```sql\nSELECT 1;\n```" },
  ];
  let version = 1;
  const requests: { text: string; context: object }[] = [];
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/businesses/studio/conversation*", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { version, messages, context: requests[1]?.context ?? {} } });
    }
    const body = route.request().postDataJSON();
    requests.push(body);
    if (requests.length === 1) return route.fulfill({ status: 429, json: {
      error: { code: "rate_limited", message: "Try later" },
    } });
    if (requests.length === 3) {
      await paused;
      return route.abort();
    }
    version++;
    messages.push({ role: "user", text: body.text }, { role: "assistant", text: "**Saved**" });
    return route.fulfill({ contentType: "application/x-ndjson", body:
      JSON.stringify({ delta: "**Saved**" }) + "\n" +
      JSON.stringify({ thread: { version, messages, context: body.context } }) + "\n",
    });
  });
  await page.route("**/projects/project1", (route) => route.fulfill({ json: {
    id: "project1", businessId: "studio", title: "Cohorts", goal: "Compare", status: "completed",
    progress: 100, teamIds: [], milestones: [], budget: "0", aiBudget: "0", aiSpent: "0",
  } }));
  await page.route("**/projects/project1/run", (route) => route.fulfill({ json: {
    state: "completed", version: 2, schedulingMode: "managed", allowedActions: [], activeAttempts: [],
  } }));
  await page.route("**/projects/project1/workflow*", (route) => route.fulfill({ json: {
    phase: "finalized", finalization: { projectId: "project1", report: {
      goal: "Cohorts", completed_tasks: [], failed_tasks: [], recommendations: [], limitations: [],
      artifacts: [{ path: ["outputs", "cohorts.md"], revision: "abcdef123456", bytes: 192, operationId: "op1", generation: 1 }],
    }, learnings: [], costs: { budget: "0", ai_spent: "0", ai_budget: "0" } },
  } }));
  const url = "/projects/new?project=project1";
  await page.goto(installed ? new URL(url, page.url()).href : url);
  const chat = page.getByRole("region", { name: "Ask Fluxus" });
  const composer = chat.getByRole("textbox", { name: "Message to Fluxus" });
  await expect(chat.locator("pre code")).toContainText("SELECT 1;");
  await chat.getByText("Edit & resend").click();
  await expect(composer).toHaveValue("Compare the cohorts");
  await composer.fill("Compare weighted cohorts");
  const context = chat.locator("summary").filter({ hasText: "Context ·" });
  await context.click();
  await chat.getByRole("checkbox", { name: /outputs\/cohorts.md/ }).check();
  await chat.getByLabel(/Business instructions/).fill("Use metric units");
  await chat.getByRole("checkbox", { name: /outputs\/cohorts.md/ }).scrollIntoViewIfNeeded();
  await chat.screenshot({ path: test.info().outputPath("chat-context.png") });
  await context.click();
  await composer.press("Control+Enter");
  await expect(composer).toHaveValue("Compare weighted cohorts");
  await chat.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(chat.locator("strong").filter({ hasText: "Saved" })).toBeVisible();
  await expect(chat.locator("strong").filter({ hasText: "Saved" })).toBeInViewport();
  expect(requests[1]).toMatchObject({ stream: true, expectedVersion: 1,
    context: { instructions: "Use metric units", files: ["outputs/cohorts.md"] } });
  await page.reload();
  await expect(chat.getByText("Compare weighted cohorts", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("chat-history.png") });
  await composer.fill("Describe assumptions");
  await composer.press("Control+Enter");
  await expect.poll(() => requests.length).toBe(3);
  await expect(chat.getByText("Waiting for reply…")).toBeInViewport();
  await chat.getByRole("button", { name: "Stop generation" }).click();
  release();
  await expect(chat.getByRole("alert")).toContainText("Generation stopped");
  await chat.screenshot({ path: test.info().outputPath("chat-stop.png") });
  await expect(composer).toHaveValue("Describe assumptions");
  await chat.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(chat.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  expect(requests).toHaveLength(3);
});

test("Agent offer requires owner confirmation and returns to the unchanged goal", async ({page})=>{
  const goal = "Compare survey replies by cohort";
  const offer = {name:"Survey Analyst",role:"Analyst",instructions:"Check totals",
    responsibilities:["Review data"],capabilities:["workspace.read"],budget:"0.75"};
  const turns: unknown[] = [];
  const approvals: unknown[] = [];
  await page.route("**/businesses/studio/providers",r=>r.fulfill({json:[
    {id:"provider",name:"Local",model:"fixture/desktop-acceptance",enabled:true}]}));
  await page.route("**/businesses/studio/conversation*",r=>{
    if(r.request().method()==="POST") turns.push(r.request().postDataJSON());
    return r.fulfill({json:{version:turns.length,context:{},messages:turns.length?[
      {role:"user",text:goal},{role:"assistant",text:"Review this proposal",agent:offer}]:[]}});
  });
  await page.route("**/businesses/studio/conversation/confirm-agent*",r=>{
    approvals.push(r.request().postDataJSON());
    return r.fulfill({json:{version:2,context:{agentIds:["new-agent"]},messages:[
      {role:"user",text:goal},{role:"assistant",text:"Review this proposal",agent:offer,createdAgentId:"new-agent"}]}});
  });
  await page.goto(installed ? new URL("/projects/new",page.url()).href : "/projects/new");
  const chat=page.getByRole("region",{name:"Ask Fluxus"});
  await chat.getByLabel("Message to Fluxus").fill(goal);
  await chat.getByLabel(/Ask Team Lead to propose/).check();
  await chat.getByRole("button",{name:"Send",exact:true}).click();
  const confirm=chat.getByRole("button",{name:/Create agent and return/});
  await expect(confirm).toBeDisabled();
  expect(turns).toEqual([expect.objectContaining({proposeAgent:true,text:goal})]);
  expect(approvals).toHaveLength(0);
  await chat.getByLabel(/I approve creating/).check();
  await chat.getByLabel(/Agent budget/).fill("0.50");
  await expect(confirm).toBeDisabled();
  await chat.getByLabel(/I approve creating/).check();
  await chat.getByRole("form",{name:"Review agent proposal"}).screenshot({path:test.info().outputPath("agent-proposal.png")});
  await confirm.click();
  await expect(chat.getByText(/created and selected/)).toBeVisible();
  await expect(chat.getByText(goal,{exact:true})).toBeVisible();
  await expect(chat.getByRole("button",{name:"Draft brief from conversation"})).toBeEnabled();
  expect(approvals).toEqual([expect.objectContaining({confirmed:true,budget:"0.50",connectionId:"provider",version:1})]);
});
