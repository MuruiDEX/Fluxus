// Desktop UI smoke with a synthetic LIVE membership and real, temporary Windows storage.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { _electron } = require("../frontend/node_modules/playwright");
const { expect } = require("../frontend/node_modules/@playwright/test");

async function launch(profile) {
  const app = await _electron.launch({
    executablePath: process.env.FLUXUS_ELECTRON_BINARY,
    args: [__dirname, "--user-data-dir=" + profile],
    env: { ...process.env, FLUXUS_DESKTOP_ORIGIN: "https://example.com" },
  });
  try {
    const main = await app.firstWindow();
    await main.waitForLoadState("domcontentloaded");
    assert.equal(await main.evaluate(() => typeof window.workspace), "undefined");
    await app.evaluate(({ session, dialog }) => {
      const target = session.fromPartition("persist:fluxus-desktop");
      dialog.showMessageBox = async (_window, options) => {
        if (!options.message.includes("workspace-proof.md") || options.detail !== "# Confirmed write\n") {
          throw new Error("The test received an unexpected write confirmation.");
        }
        return { response: 1 };
      };
      let registered = null;
      let deviceProof = null;
      let status = "pending";
      const fixtures = {
        "/api/v1/auth/me": { user: { id: "test-owner" }, businesses: ["biz_fixture"], csrf_token: "synthetic-csrf" },
        "/api/v1/businesses/biz_fixture": { name: "Synthetic business" },
        "/api/v1/businesses/biz_fixture/projects": {
          items: [{ id: "project_fixture", title: "Cohort review" }],
        },
        "/api/v1/businesses/biz_fixture/projects/project_fixture": {
          id: "project_fixture", businessId: "biz_fixture", title: "Cohort review", goal: "Review cohort",
        },
        "/api/v1/businesses/biz_fixture/projects/project_fixture/workflow": {
          phase: "finalized", briefId: "brief_fixture",
          finalization: { report: { recommendations: ["Keep cohort B"] } },
        },
        "/api/v1/businesses/biz_fixture/projects/project_fixture/tasks": {
          total: 2, items: [
            { businessId: "biz_fixture", projectId: "project_fixture", id: "analysis_a",
              status: "completed", title: "Margin", ownerAgentId: "analyst_a", summary: "24 percent margin" },
            { businessId: "biz_fixture", projectId: "project_fixture", id: "analysis_b",
              status: "working", title: "Pending", ownerAgentId: "analyst_b", summary: "Not a result" },
          ],
        },
      };
      target.fetch = async (url, options = {}) => {
        const parsed = new URL(url);
        const deviceRoute = "/api/v1/businesses/biz_fixture/runtime/devices";
        if (parsed.origin === "https://example.com" && parsed.pathname.startsWith(deviceRoute)) {
          if (parsed.pathname.endsWith("/operations") && !options.method) return Response.json([]);
          if (!options.method) return Response.json(registered ? [registered] : []);
          if (options.headers?.["X-CSRF-Token"] !== "synthetic-csrf") {
            return Response.json({}, { status: 403 });
          }
          if (parsed.pathname === deviceRoute && options.method === "POST") {
            const id = JSON.parse(options.body).id;
            deviceProof = options.headers?.["X-Runtime-Proof"];
            if (!/^[0-9a-f]{64}$/.test(deviceProof)) return Response.json({}, { status: 403 });
            registered = { id, lastSeenAt: new Date().toISOString(), revoked: false };
            return Response.json(registered);
          }
          if (options.method === "POST" && parsed.pathname === deviceRoute + "/" + registered?.id + "/heartbeat"
            && options.headers["X-Runtime-Proof"] === deviceProof) {
            return Response.json(registered);
          }
          if (options.method === "DELETE" && parsed.pathname === deviceRoute + "/" + registered?.id) {
            registered = { ...registered, revoked: true };
            return Response.json(registered);
          }
          const projectRoute = deviceRoute + "/" + registered?.id + "/projects/project_fixture";
          if (options.headers["X-Runtime-Proof"] === deviceProof && parsed.pathname.startsWith(projectRoute)) {
            if (options.method === "PUT") return Response.json(JSON.parse(options.body));
            if (parsed.pathname.endsWith("/poll")) return Response.json({
              job: status === "pending" ? {
                id: "smoke-operation", taskId: "smoke-task", generation: 1,
                operation: "workspace.create", expiresAt: Date.now() + 60000,
                arguments: { path: ["outputs", "workspace-proof.md"], text: "# Confirmed write\n" },
              } : null,
            });
            if (parsed.pathname.endsWith("/start")) {
              status = "running";
              return Response.json({ state: status });
            }
            if (parsed.pathname.endsWith("/result")) {
              const result = JSON.parse(options.body);
              if (status !== "running" || result.state !== "succeeded" || !result.data?.revision) {
                return Response.json({}, { status: 422 });
              }
              status = result.state;
              return Response.json({ state: status });
            }
          }
          return Response.json({}, { status: 404 });
        }
        const body = parsed.origin === "https://example.com" ? fixtures[parsed.pathname] : null;
        return Response.json(body ?? {}, { status: body ? 200 : 403 });
      };
    });
    const created = app.waitForEvent("window");
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items[1].click());
    const panel = await created;
    await panel.getByLabel("Business").selectOption({ label: "Synthetic business" });
    await panel.getByRole("combobox", { name: "Project", exact: true }).selectOption({ label: "Cohort review" });
    await expect(panel.getByRole("button", { name: "outputs/" })).toBeVisible();
    return { app, panel };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function smoke() {
  if (!process.env.FLUXUS_ELECTRON_BINARY) throw new Error("Set FLUXUS_ELECTRON_BINARY to electron.exe.");
  const profile = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "fluxus-panel-"));
  let run;
  try {
    run = await launch(profile);
    const { panel } = run;
    await panel.getByRole("button", { name: "Register this desktop" }).click();
    await expect(panel.locator("#runtimeStatus")).toContainText("Registered device");
    await expect(panel.getByLabel("Allow reading this project folder")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Connect project folder" })).toBeDisabled();
    const localProject = await panel.locator("#workspaceRoot").textContent();
    await panel.getByLabel("Allow proposing writes that require confirmation").check();
    await panel.getByRole("button", { name: "Save permissions" }).click();
    await expect(panel.locator("#feedback")).toContainText("Saved");
    await panel.getByRole("button", { name: "Start project runtime" }).click();
    await expect(panel.getByRole("list", { name: "Recent workspace operations" })).toContainText("succeeded");
    assert.equal(await fs.readFile(path.join(localProject, "outputs", "workspace-proof.md"), "utf8"),
      "# Confirmed write\n");
    await panel.getByRole("button", { name: "Stop project runtime" }).click();
    if (process.env.FLUXUS_RUNTIME_SCREENSHOT) {
      await panel.screenshot({ path: process.env.FLUXUS_RUNTIME_SCREENSHOT });
    }
    await panel.getByRole("button", { name: "Revoke this desktop" }).click();
    await expect(panel.locator("#runtimeStatus")).toContainText("No active device registration");
    await panel.getByRole("button", { name: "Export completed task results" }).click();
    const exported = panel.getByRole("button", { name: /completed-tasks-.*\.json/ });
    await exported.click();
    await expect(panel.locator("#previewText")).toContainText("24 percent margin");
    await expect(panel.locator("#previewText")).not.toContainText("Not a result");
    await panel.getByLabel("New name").fill("scratch.txt");
    await panel.getByRole("button", { name: "Create file" }).click();
    await panel.getByRole("button", { name: /scratch.txt/ }).click();
    await expect(panel.locator("#previewText")).toHaveText("Empty file.");
    await panel.getByLabel("New file name").fill("renamed.txt");
    await expect(panel.getByLabel("New file name")).toHaveValue("renamed.txt");
    await panel.getByRole("button", { name: "Rename file" }).click();
    await expect(panel.getByRole("button", { name: /renamed.txt/ })).toBeVisible();
    await panel.getByRole("button", { name: /renamed.txt/ }).click();
    await panel.getByRole("button", { name: "Edit text…" }).click();
    await panel.getByLabel("Proposed text").fill("Actual local file");
    await panel.getByRole("button", { name: "Apply edit" }).click();
    await expect(panel.locator("#previewText")).toHaveText("Actual local file");
    await panel.getByLabel("New name").fill("temporary-folder");
    await panel.getByRole("button", { name: "Create folder" }).click();
    await panel.getByRole("button", { name: "temporary-folder/" }).click();
    await panel.getByLabel("New folder name").fill("renamed-folder");
    await panel.getByRole("button", { name: "Rename folder" }).click();
    await expect(panel.getByRole("heading", { name: "outputs / renamed-folder" })).toBeVisible();
    await run.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0 });
    });
    await panel.getByRole("button", { name: "Move empty folder to Recycle Bin…" }).click();
    await expect(panel.locator("#feedback")).toHaveText("Removal canceled.");
    await expect(panel.getByRole("heading", { name: "outputs / renamed-folder" })).toBeVisible();
    await run.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 });
    });
    await panel.getByRole("button", { name: "Move empty folder to Recycle Bin…" }).click();
    await expect(panel.getByRole("heading", { name: "outputs", exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "renamed-folder/" })).toHaveCount(0);
    await panel.getByRole("button", { name: "Save project goal" }).click();
    await panel.getByRole("button", { name: /project-goal-.*\.json/ }).click();
    await expect(panel.locator("#previewText")).toContainText("Review cohort");
    await panel.getByRole("button", { name: "Export final report" }).click();
    await panel.getByRole("button", { name: /final-report-.*\.json/ }).click();
    await expect(panel.locator("#previewText")).toContainText("Keep cohort B");
    if (process.env.FLUXUS_WORKSPACE_SCREENSHOT) {
      await panel.screenshot({ path: process.env.FLUXUS_WORKSPACE_SCREENSHOT });
    }
    await run.app.close();
    run = await launch(profile);
    await run.panel.getByRole("button", { name: "outputs/" }).click();
    await expect(run.panel.getByRole("button", { name: /renamed.txt/ })).toBeVisible();
    await run.panel.getByRole("button", { name: /renamed.txt/ }).click();
    await expect(run.panel.locator("#previewText")).toHaveText("Actual local file");
    await run.panel.getByRole("button", { name: /completed-tasks-.*\.json/ }).click();
    await expect(run.panel.locator("#previewText")).toContainText('"taskId": "analysis_a"');
    console.log("Native workspace UI, text export, create, rename and restart passed with real local files.");
  } finally {
    if (run) await run.app.close().catch(() => {});
    await fs.rm(profile, { recursive: true, force: true });
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
