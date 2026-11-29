import { expect, test, type Page, type Route } from "@playwright/test";

async function officeFixture(page: Page, observations: (route: Route, business: string, project: string) => Promise<void>) {
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const send = (json: unknown) => route.fulfill({json});
    const list = (items:unknown[]) => send({items,total:items.length,limit:100,offset:0,contract:"1"});
    if (path.endsWith("/auth/me")) return send({user:{id:"owner",displayName:"Owner",email:"owner@example.test"},businesses:["alpha","beta"],csrf_token:"fixture"});
    const [, business, resource, project, action] = path.match(/\/businesses\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/) ?? [];
    if (!resource) return send({id:business,name:business,ownerName:"Owner",healthBreakdown:[],metrics:{},revenueSeries:[]});
    if (resource === "projects" && !project) return list(["first","second"].map(id => ({
      id,businessId:business,title:id,goal:id,status:"in_progress",teamIds:[],milestones:[],progress:0,budget:"10",aiBudget:"5",aiSpent:"0",deadline:"",
    })));
    if (resource === "agents" && action === "capabilities") return send({agentId:"analyst",enabled:true,capabilities:[
      {id:"task.result",title:"Read task results",description:"Read completed work",risk:"read",approvalRequired:false},
    ]});
    if (resource === "agents") return list([{id:"analyst",businessId:business,name:"Avery",role:"Analyst",tools:[],permissions:{},responsibilities:[],performance:{},status:"available",hired:true,avatarHue:195}]);
    if (action === "tasks") return list([{id:"research",title:"Research",businessId:business,projectId:project,
      ownerAgentId:"analyst",status:"completed",dependsOn:[],progress:100,costAccrued:"1",etaMinutes:0,summary:"Saved output"}]);
    if (action === "run") return send({state:"idle",runId:null,schedulingMode:"manual",version:0,allowedActions:["start"],updatedAt:null});
    if (action === "observability") return observations(route, business, project);
    if (action === "workflow") return send({phase:"finalized",briefId:"brief",finalization:{
      projectId:project,report:{goal:"Saved report",completed_tasks:[],failed_tasks:[],limitations:[],recommendations:[]},
      learnings:[{id:"learning",title:"Recorded finding",body:"Saved learning"}],costs:{budget:"10",ai_budget:"5",ai_spent:"1",note:""},
    }});
    return list([]);
  });
}

for (const width of [1440, 390, 320]) {
  test(`inspect overlapping generations and see one settle at ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height: 900});
    let settled = false;
    await officeFixture(page, route => {
      const params = new URL(route.request().url()).searchParams;
      const task = params.get("task_id");
      const generation = Number(params.get("generation"));
      const current = task === "research" ? 2 : 5;
      const older = params.has("cursor");
      const items = generation ? [{id:`${task}-${generation}-${older}`, taskId:task, generation,
        kind:"model_outcome", status:older ? "started" : "succeeded", occurredAt:"2026-10-01T12:00:00Z"}] : [];
      return route.fulfill({json:{items,
        attempts:task && !older ? [current, 1].map(generation => ({generation})) : null,
        nextCursor:generation && !older ? "more" : null, executionCoverage:"partial"}});
    });
    const attempts = [
      {taskId:"research", agentId:"analyst", generation:2, status:"working"},
      {taskId:"analysis", agentId:"analyst", generation:5, status:"working"},
    ];
    await page.route("**/projects/first/run", route => route.fulfill({json:{
      state:"running",runId:"managed",schedulingMode:"managed",version:1,allowedActions:[],
      activeTaskId:settled ? "analysis" : "research", activeAttempts:settled ? attempts.slice(1) : attempts,
    }}));
    await page.route("**/projects/first/tasks*", route => {
      const items = ["research","analysis","report"].map((id, i) => ({
        id, title:id, businessId:"alpha", projectId:"first", ownerAgentId:"analyst",
        status:i === 2 ? "waiting_dependency" : settled && i === 0 ? "completed" : "working",
        dependsOn:i === 2 ? ["research","analysis"] : [], progress:0, costAccrued:"0", etaMinutes:0,
      }));
      return route.fulfill({json:{items,total:3,limit:100,offset:0,contract:"v1"}});
    });
    await page.goto("/office");
    const map = page.getByRole("region",{name:"Dependency map"});
    const node = (id:string) => map.locator(".office-map-node").filter({has:page.getByText(id,{exact:true})});
    const inspector = map.getByRole("region",{name:"Task inspector"});
    await expect(page.getByText("2 active attempts",{exact:true})).toBeVisible();
    for (const attempt of attempts) {
      await node(attempt.taskId).click();
      await expect(inspector.getByRole("heading",{name:attempt.taskId,exact:true})).toBeVisible();
      await expect(inspector.getByText(`Generation ${attempt.generation} · working · Avery`)).toBeVisible();
      const selector = inspector.getByRole("combobox", {name:"Execution attempt"});
      await expect(selector).toHaveValue("");
      await selector.selectOption("1");
      await expect(inspector.getByText("Outcome unavailable", {exact:true})).toBeVisible();
      await inspector.getByRole("button",{name:"Load older events"}).click();
      await expect(inspector.getByRole("list", {name:"Task history events"}).getByRole("listitem")).toHaveCount(2);
      await selector.selectOption(String(attempt.generation));
      await expect(inspector.getByText("Attempt active", {exact:true})).toBeVisible();
      await expect(inspector.locator("[data-event-id]")).toHaveAttribute("data-event-id",
        `${attempt.taskId}-${attempt.generation}-false`);
      await expect(map.locator('.office-map-node[data-state="running"]')).toHaveCount(2);
    }
    settled = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText("1 active attempt",{exact:true})).toBeVisible();
    await expect(node("research")).toHaveAttribute("data-state","completed");
    await expect(node("analysis")).toHaveAttribute("aria-pressed","true");
    await expect(node("analysis")).toHaveText(/Running · Gen 5/);
    await expect(node("report")).toHaveAttribute("data-state","waiting_dependency");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByLabel("Project",{exact:true}).selectOption("second");
    await expect(inspector).toHaveCount(0);
    await expect(page.getByText("1 active attempt",{exact:true})).toHaveCount(0);
  });
}

test("Workforce handoff opens the source result in the graph", async ({page}) => {
  await officeFixture(page, route => route.fulfill({json:{items:[{
    id:"receipt",kind:"result_retrieved",status:"completed",toolName:"task.result",
    taskId:"review",relatedTaskId:"research",actorAgentId:"analyst",occurredAt:"2026-11-29T12:00:00Z",
  }],nextCursor:null,executionCoverage:"partial"}}));
  await page.route("**/projects/first/tasks*", route => {
    const items = ["research", "review"].map((id, i) => ({
      id,title:i ? "Review" : "Research",businessId:"alpha",projectId:"first",ownerAgentId:"analyst",
      status:"completed",dependsOn:i ? ["research"] : [],progress:100,costAccrued:"1",etaMinutes:0,summary:"Saved output",
    }));
    return route.fulfill({json:{items,total:2,limit:100,offset:0,contract:"1"}});
  });
  await page.goto("/office");
  const history = page.getByRole("region",{name:"Project history",exact:true});
  await expect(history.getByRole("button",{name:/Receiving task — Review/})).toBeVisible();
  await history.getByRole("button",{name:/Source result — Research/}).press("Enter");
  await expect(page.locator(".office-map-node").filter({hasText:"Research"})).toHaveAttribute("aria-pressed","true");
});

test("Office scopes observations, recovers on reconnect and renders saved results", async ({page}) => {
  let outage = false;
  const reads: string[] = [];
  await officeFixture(page, async (route, business, project) => {
      reads.push(business + "/" + project);
      if (outage) return route.fulfill({status:503,json:{detail:"Unavailable"}});
      const event = {id:"event-1",kind:"tool_outcome",status:"completed",toolName:business+"-"+project+"-lookup",taskId:"research",
        actorAgentId:"analyst",occurredAt:"2026-10-01T12:00:00Z",privatePayload:"SHOULD_NEVER_RENDER"};
      return route.fulfill({json:{items:[event,event],nextCursor:null,executionCoverage:"partial"}});
  });
  await page.goto("/office");
  const panel = page.getByRole("complementary",{name:"Office operations"});
  await panel.getByRole("button",{name:"Tools"}).click();
  await expect(panel.getByText("alpha-first-lookup",{exact:true})).toHaveCount(1);
  await expect(page.getByText("SHOULD_NEVER_RENDER")).toHaveCount(0);
  await page.locator(".office-map-node").filter({hasText:"Research"}).click();
  const inspector = page.getByRole("region",{name:"Task inspector"});
  await expect(inspector.getByText("Read task results")).toBeVisible();
  await expect(inspector.getByText("alpha-first-lookup",{exact:true})).toBeVisible();
  await page.getByLabel("Project",{exact:true}).selectOption("second");
  await expect(panel.getByText("alpha-second-lookup",{exact:true})).toBeVisible();
  await expect(page.getByText("alpha-first-lookup")).toHaveCount(0);
  await expect(inspector).toHaveCount(0);
  // Keep a different resource in flight when connectivity returns.
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/projects/second/tasks*", async route => {
    entered();
    await held;
    await route.fallback();
  }, { times: 1 });
  outage = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await started;
  await expect(panel.getByText(/Execution history unavailable/)).toBeVisible();
  outage = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  release();
  await expect(panel.getByText("alpha-second-lookup",{exact:true})).toBeVisible();
  await expect(panel.getByText(/Execution history unavailable/)).toHaveCount(0);
  await panel.getByRole("button",{name:"Results"}).click();
  await expect(panel.getByText(/Recorded finding/)).toBeVisible();
  await page.getByLabel("Select business").selectOption("beta");
  await expect(panel.getByText(/^beta-.*-lookup$/)).toBeVisible();
  await expect(page.getByText(/^alpha-.*-lookup$/)).toHaveCount(0);
  expect(reads).toContain("alpha/second");
});

for (const width of [1440, 390, 320]) {
  test(`navigate and reconnect to paged history at ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height:900});
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    let newest = 127;
    let failOlder = true;
    let hold = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const filters: string[] = [];
    await officeFixture(page, async (route, business, project) => {
      const params = new URL(route.request().url()).searchParams;
      const task = params.get("task_id");
      const cursor = params.get("cursor");
      filters.push([business, project, task, cursor].join("/"));
      if (hold && business === "alpha" && task && cursor) await pending;
      if (failOlder && cursor && !task) {
        failOlder = false;
        return route.fulfill({status:503, json:{detail:"Unavailable"}});
      }
      const start = cursor ? Number(cursor.split("~")[1]) - 1 : newest;
      const items = Array.from({length:start}, (_, i) => {
        const n = start - i;
        const examples = [
          {kind:"model_invocation", status:"requested", model:"fixture-model"},
          {kind:"tool_invocation", status:"requested", toolName:"task.result"},
          {kind:"tool_outcome", status:"completed", toolName:"task.result"},
          {kind:"result_retrieved", status:"completed"},
        ];
        return {id:`${business}-${project}-${n}`, occurredAt:new Date(Date.UTC(2026,10,20,12,0,n)).toISOString(),
          ...examples[n % examples.length], generation:2, actorAgentId:"analyst",
          taskId:n % 3 ? "research" : null, relatedTaskId:n % 6 === 0 ? "research" : null,
          privatePayload:"HIDDEN_FIXTURE"};
      }).filter(row => !task || row.taskId === task || row.relatedTaskId === task);
      const pageItems = items.slice(0,50);
      const nextCursor = items.length > 50 ? "older~" + pageItems.at(-1)!.id.split("-").at(-1) : null;
      return route.fulfill({json:{items:pageItems,nextCursor,executionCoverage:"partial"}});
    });
    await page.goto("/office");
    const projectHistory = page.getByRole("region",{name:"Project history",exact:true});
    const rows = projectHistory.getByRole("listitem");
    await expect(rows).toHaveCount(50);
    await projectHistory.getByRole("button",{name:"Load older events"}).click();
    await expect(projectHistory.getByText("Older events could not be loaded.")).toBeVisible();
    await expect(rows).toHaveCount(50);
    await projectHistory.getByRole("button",{name:"Retry older events"}).click();
    await expect(rows).toHaveCount(100);
    const list = projectHistory.getByRole("list");
    await list.evaluate(el => { el.scrollTop = 1000; });
    const anchor = await list.evaluate(el => [...el.children].find(row => row.getBoundingClientRect().top >= el.getBoundingClientRect().top)?.getAttribute("data-event-id"));
    const top = () => list.locator(`[data-event-id="${anchor}"]`).evaluate(el => el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top);
    const before = await top();
    newest += 3;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(rows).toHaveCount(103);
    expect(Math.abs(await top() - before)).toBeLessThan(3);
    await projectHistory.getByRole("button",{name:"Load older events"}).click();
    await expect(rows).toHaveCount(130);
    await expect(projectHistory.getByText(/Beginning of available history/)).toBeVisible();
    await expect(projectHistory.getByText("Project-level event").first()).toHaveCount(1);
    await projectHistory.locator('[data-event-id="alpha-first-126"]').getByRole("button",{name:"Show Research in graph"}).press("Enter");
    const node = page.locator(".office-map-node").filter({hasText:"Research"});
    await expect(node).toBeFocused();
    await expect(node).toHaveAttribute("aria-pressed","true");
    const taskHistory = page.getByRole("region",{name:"Task history",exact:true});
    await expect(taskHistory.getByRole("listitem")).toHaveCount(50);
    await taskHistory.getByRole("button",{name:"Load older events"}).click();
    await expect(taskHistory.getByRole("listitem")).toHaveCount(100);
    await expect(taskHistory.getByText("Project-level event")).toHaveCount(0);
    await taskHistory.getByRole("button",{name:"View project history"}).click();
    await expect(projectHistory.getByRole("heading")).toBeFocused();
    await expect(rows).toHaveCount(130);
    await taskHistory.evaluate(el => el.scrollIntoView({block:"center"}));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(page.getByText("HIDDEN_FIXTURE")).toHaveCount(0);
    await test.info().attach(`history-${width}`,{body:await page.screenshot(),contentType:"image/png"});

    hold = true;
    await taskHistory.getByRole("button",{name:"Load older events"}).click();
    await expect(taskHistory.getByRole("button",{name:"Loading older events…"})).toBeDisabled();
    // Mobile business switching uses the navigation drawer. Project selection is
    // available at each width and exercises the same scoped cancellation.
    if (width === 1440) await page.getByLabel("Select business").selectOption("beta");
    await page.getByLabel("Project",{exact:true}).selectOption("second");
    release();
    await expect(taskHistory).toHaveCount(0);
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toHaveAttribute("data-event-id", /-second-130$/);
    await expect(page.locator('[data-event-id^="alpha-first-"]')).toHaveCount(0);
    expect(filters.some(value => value.startsWith("alpha/first/research/older~"))).toBe(true);
  });
}
