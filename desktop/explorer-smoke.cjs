// Isolated Electron UI regression. Native files are real, model and OS actions are test doubles.
const { _electron } = require("../frontend/node_modules/playwright");
const { expect } = require("../frontend/node_modules/@playwright/test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createWorkspaces } = require("./workspaces.cjs");
const { createLocalRuntime } = require("./local-runtime.cjs");

async function run() {
  const installed = process.env.FLUXUS_INSTALLED_TEST_EXE;
  const origin = "https://127.0.0.1:3288";
  const profile = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),"fluxus-explorer-"));
  const scope = {origin,user:"owner",business:"studio",project:"project1",device:"local-test"};
  const store = createWorkspaces(profile);
  const root = await store.ensure(scope);
  await fs.writeFile(path.join(root,"outputs","cohorts.md"),"# Verified local result");
  await fs.writeFile(path.join(root,"inputs","cohorts.csv"),"sample,count\nA,30");
  await fs.writeFile(path.join(root,"inputs","notes.txt"),"Local notes");
  await fs.writeFile(path.join(root,"inputs","data.json"),'{"total":30}');
  const app = await _electron.launch({
    executablePath:installed || process.env.FLUXUS_ELECTRON_BINARY,
    args:[...(installed ? [] : [__dirname]),"--user-data-dir="+profile],
    env:{...process.env, FLUXUS_DESKTOP_ORIGIN:origin},
  });
  try {
    app.context().setDefaultTimeout(12000);
    const main = await app.firstWindow();
    await main.waitForLoadState("networkidle",{timeout:25000});
    assert.equal(new URL(main.url()).origin, origin);
    main.on("pageerror",e=>console.log(e.message.slice(0,130)));
    const project = {id:"project1",businessId:"studio",title:"Cohort review",goal:"Compare",status:"completed",
      progress:100,teamIds:[],milestones:[],budget:"0",aiBudget:"0",aiSpent:"0"};
    const me = {user:{id:"owner",email:"owner@example.test",displayName:"Owner"},businesses:["studio"],csrf_token:"test-token"};
    assert.deepEqual(await app.evaluate(({app})=>[app.getPath("userData"),app.isPackaged]),[profile,!!installed]);
    const encrypted = await app.evaluate(({safeStorage,session,dialog,shell},cfg)=>{
      const live=session.fromPartition("persist:fluxus-desktop");
      const fixtures={
        "/api/v1/auth/me":cfg.me,
        "/api/v1/businesses/studio/projects/project1":cfg.project,
        "/api/v1/businesses/studio/runtime/devices":[{id:"local-test",revoked:false}],
      };
      live.fetch=async url=>{
        const parsed=new URL(url), data=fixtures[parsed.pathname];
        return Response.json(data ?? {},{status:parsed.origin===cfg.origin && data?200:403});
      };
      dialog.showMessageBox=async (_win,o)=>({response:o.detail?.startsWith("outputs/cohorts.md")?1:0});
      shell.openPath=async file=>{if (!file.startsWith(cfg.root)) throw Error("outside scope");return "";};
      return safeStorage.encryptString(JSON.stringify({id:"local-test",proof:"test-only"})).toString("base64");
    },{me,project,root,origin});
    const digest = require("node:crypto").createHash("sha256").update(JSON.stringify([origin,"owner","studio"])).digest("hex");
    await fs.writeFile(path.join(profile,"runtime-device-"+digest+".bin"),Buffer.from(encrypted,"base64"));
    let sent;
    await main.route("**/api/v1/**",async route=>{
      const p=new URL(route.request().url()).pathname;
      const empty={items:[],total:0,offset:0,limit:50,nextCursor:null};
      if (p.endsWith("/conversation") && route.request().method()==="POST") sent=route.request().postDataJSON();
      const json=p.endsWith("/auth/me")?me:p.endsWith("/studio")?{id:"studio",name:"Studio",metrics:{},revenueSeries:[],healthBreakdown:[]}:
        p.endsWith("/project1")?project:p.endsWith("/conversation")?{version:sent?1:0,context:{},messages:sent?[{role:"assistant",text:"Received once"}]:[]}:
        p.endsWith("/run")?{version:1,state:"completed",schedulingMode:"managed",allowedActions:[],activeAttempts:[]}:
        p.endsWith("/workflow")?{phase:"finalized",finalization:{projectId:"project1",learnings:[],costs:{budget:"1",ai_spent:"0.02",ai_budget:"1"},
          report:{goal:"Review",completed_tasks:[],failed_tasks:[],recommendations:[],limitations:[],
            artifacts:[{operationId:"a",path:["outputs","cohorts.md"],bytes:23,generation:1,taskId:"t",revision:"123abc"}]}}}:
        p.endsWith("/usage")?{...empty,items:[{businessId:"studio",projectId:"project1",totalTokens:152}],total:1,summary:{confirmedCost:"0.02",estimatedCost:"0.00",unknownCount:0}}:
        p.endsWith("/observability")?{...empty,items:[{id:"e",kind:"tool_outcome",status:"succeeded",toolName:"workspace.create",occurredAt:"2026-12-10T00:00:00Z"}]}:empty;
      await route.fulfill({json});
    });
    await main.goto(origin+"/projects/new?project=project1",{waitUntil:"domcontentloaded"});
    await main.getByRole("button",{name:"Project files",exact:true}).click();
    const panel=()=>app.context().pages().find(p=>p.url().endsWith("explorer.html"));
    await expect.poll(()=>!!panel()).toBe(true);
    const explorer=panel();
    await explorer.getByRole("button",{name:/inputs/}).click();
    for (const [name,text] of [["cohorts.csv","A,30"],["notes.txt","Local notes"],["data.json",'"total": 30']]) {
      await explorer.getByText(name,{exact:false}).first().click();
      await expect(explorer.locator("#preview")).toContainText(text);
      await expect(explorer.locator("#attach")).toBeDisabled();
    }
    await explorer.getByRole("button",{name:/inputs/}).click();
    await createLocalRuntime(profile,store).setGrant(scope,{read:true,write:false});
    await explorer.locator("#refresh").click();
    await expect(explorer.locator("#status")).toContainText("read on");
    await explorer.getByRole("button",{name:/outputs/}).click();
    await explorer.getByRole("button",{name:/cohorts.md/}).click();
    await expect(explorer.locator("#preview")).toContainText("Verified local result");
    await explorer.locator("#folder").click();
    await explorer.locator("#open").click();
    await expect(explorer.locator("#notice")).toBeEmpty();
    const shot=async (name,page)=>{if(process.env.FLUXUS_RUNTIME_EVIDENCE_DIR) await page.screenshot({
      path:path.join(process.env.FLUXUS_RUNTIME_EVIDENCE_DIR,name+".png")});};
    await shot("explorer",explorer);
    await explorer.locator("#attach").click();
    await expect(main.getByText(/Send once/)).toBeVisible();
    await shot("attachment",main);
    await main.getByLabel("Message to Fluxus").fill("Analyze this file");
    await main.getByRole("button",{name:"Send",exact:true}).click();
    await expect(main.getByText("Received once")).toBeVisible();
    assert.equal(sent.attachment.text,"# Verified local result");
    await expect(main.getByText(/Send once/)).toHaveCount(0);
    const activity=main.getByRole("region",{name:"Execution activity"});
    await expect(activity).toContainText("152 recorded tokens");
    await expect(activity).toContainText("workspace.create");
    await activity.scrollIntoViewIfNeeded();
    await shot("execution",main);
    await main.getByRole("button",{name:"outputs/cohorts.md"}).click();
    await expect.poll(()=>!!panel()).toBe(true);
    await expect(panel().locator("#preview")).toContainText("Verified local result");
    console.log("Explorer smoke passed",installed?"installed":"development");
  } finally {await app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
