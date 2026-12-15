const { BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { basename, dirname, extname, join, relative: relativePath } = require("node:path");
const { pathToFileURL } = require("node:url");
const { createWorkspaces, isWindowsUserProfile, MAX_BYTES, MAX_ENTRIES } = require("./workspaces.cjs");
const { createLocalRuntime } = require("./local-runtime.cjs");
const { deviceStore } = require("./runtime-device-store.cjs");

const CHANNEL = "fluxus:local-workspace";
const PAGE = join(__dirname, "workspace.html");
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function isWorkspaceSender(event, contents) {
  return event.sender === contents && event.senderFrame === contents.mainFrame
    && event.senderFrame.url === pathToFileURL(PAGE).href;
}

function workspaceMenu(main, origin, clientSession, profile) {
  const workspaces = createWorkspaces(profile);
  const runtime = createLocalRuntime(profile, workspaces);
  const devices = deviceStore(profile, origin);
  let panel = null;
  let pending = false;
  let requestedScope = null;
  async function api(route, options = {}) {
    const headers = { "X-Client-Contract": "1", Accept: "application/json", ...options.headers };
    const res = await clientSession.fetch(origin + "/api/v1" + route, {
      ...options,
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error("Sign in to the LIVE workspace and verify access to the project.");
    return res.json();
  }

  const refreshExplorer = require("./explorer.cjs").installExplorer({
    main, origin, profile, api, workspaces, devices, runtime,
  });

  ipcMain.handle(CHANNEL, async (event, command) => {
    if (!panel || !isWorkspaceSender(event, panel.webContents) || pending) {
      return { error: "Workspace request unavailable." };
    }
    pending = true;
    try {
      if (process.platform !== "win32"
        || !isWindowsUserProfile(profile, [process.env.LOCALAPPDATA, process.env.APPDATA])) {
        throw new Error("Workspace files require a local Windows user profile.");
      }
      await workspaces.checked(profile);
      const me = await api("/auth/me");
      const user = me.user?.id;
      if (!user || !Array.isArray(me.businesses)) throw new Error("Sign in to Fluxus LIVE.");
      if (command.action === "businesses") {
        const selection = requestedScope && me.businesses.includes(requestedScope.business) ? requestedScope : null;
        return { selection, businesses: await Promise.all(me.businesses.filter(id => TOKEN.test(id)).slice(0, 100)
          .map(async id => ({ id, name: (await api("/businesses/" + id)).name }))) };
      }
      const { business, project, relative = [] } = command;
      if (typeof business !== "string" || !TOKEN.test(business) || !me.businesses.includes(business)) {
        throw new Error("Choose a business you can access.");
      }
      const deviceRoute = "/businesses/" + business + "/runtime/devices";
      const csrf = { "X-CSRF-Token": me.csrf_token };
      if (command.action === "runtimeStatus") {
        const local = await devices.read(user, business);
        if (!local) return { device: null };
        const registered = await api(deviceRoute);
        let device = registered.find(entry => entry.id === local.id);
        if (device && !device.revoked) {
          device = await api(deviceRoute + "/" + local.id + "/heartbeat", {
            method: "POST", headers: { ...csrf, "X-Runtime-Proof": local.proof },
          });
        }
        return { device: device ?? { id: local.id, revoked: false, pending: true } };
      }
      if (command.action === "runtimeRegister") {
        const local = await devices.enroll(user, business);
        const headers = { ...csrf, "X-Runtime-Proof": local.proof, "Content-Type": "application/json" };
        const device = await api(deviceRoute, {
          method: "POST", headers, body: JSON.stringify({ id: local.id }),
        });
        return { device };
      }
      if (command.action === "runtimeRevoke") {
        const local = await devices.read(user, business);
        if (local) {
          const registered = await api(deviceRoute);
          if (registered.some(entry => entry.id === local.id)) {
            await api(deviceRoute + "/" + local.id, { method: "DELETE", headers: csrf });
          }
          await devices.forget(user, business);
        }
        return { device: null };
      }
      const route = "/businesses/" + business + "/projects";
      if (command.action === "projects") {
        const projects = await api(route + "?limit=200");
        return { projects: projects.items.map(({ id, title }) => ({ id, title })) };
      }
      if (command.action === "businessFolder" || command.action === "projectFolder") {
        await workspaces.connect();
      }
      if (typeof project !== "string" || !TOKEN.test(project)) throw new Error("Choose a project.");
      const projectRecord = await api(route + "/" + project);
      if (projectRecord.id !== project || projectRecord.businessId !== business) {
        throw new Error("Project access denied.");
      }
      const identity = { origin, user, business, project };
      if (command.action === "initialize" || command.action === "selectManaged") {
        if (command.action === "selectManaged") {
          const managed = await workspaces.locate(identity);
          if (!managed) throw new Error("Create the managed folder for this project first.");
          const { canceled, filePaths } = await dialog.showOpenDialog(panel, {
            title: "Select this project's managed folder",
            defaultPath: managed,
            properties: ["openDirectory"],
          });
          if (canceled) return { canceled: true };
          if (filePaths.length !== 1 || relativePath(managed, filePaths[0]) !== ""
            || await workspaces.locate(identity) !== managed) {
            throw new Error("Only this project's existing managed folder is supported.");
          }
          const confirmed = await api("/auth/me");
          if (confirmed.user?.id !== user || !confirmed.businesses?.includes(business)) {
            throw new Error("Your workspace session changed. Select the project again.");
          }
          await api(route + "/" + project);
        } else {
          await workspaces.ensure(identity);
        }
        return {};
      }
      if (command.action === "openConversation") {
        if (!await workspaces.locate(identity)) throw new Error("Initialize the managed folder first.");
        const url = new URL(main.webContents.getURL());
        if (url.pathname !== "/projects/new" || url.searchParams.get("project") !== project) {
          await main.loadURL(origin + "/projects/new?" + new URLSearchParams({
            project, workspaceBusiness: business,
          }));
        }
        main.focus();
        return {};
      }
      if (["runtimeGrant", "runtimePermissions", "runtimePoll", "runtimeHistory"].includes(command.action)) {
        const local = await devices.read(user, business);
        if (!local) throw new Error("Register this desktop before changing project permissions.");
        const registered = await api(deviceRoute);
        if (!registered.some(device => device.id === local.id && !device.revoked)) {
          throw new Error("The device is inactive. Register an active device first.");
        }
        const scope = { ...identity, device: local.id };
        if (command.action === "runtimePermissions") return runtime.permissions(scope);
        const route = deviceRoute + "/" + local.id + "/projects/" + project;
        const headers = { ...csrf, "X-Runtime-Proof": local.proof, "Content-Type": "application/json" };
        if (command.action === "runtimeHistory") {
          const history = await api(route + "/operations", { headers });
          for (const entry of history) entry.recovery = await runtime.reconcile(scope, entry);
          return { history };
        }
        if (command.action === "runtimePoll") {
          const access = await runtime.permissions(scope);
          if (!access.read && !access.write) throw new Error("Save workspace access before connecting the runtime.");
          const { job, pendingCount } = await api(route + "/poll", { method: "POST", headers });
          if (!job) return { operation: null, pendingCount };
          if (typeof job.id !== "string" || !TOKEN.test(job.id)) throw new Error("Invalid operation delivery.");
          const action = route + "/operations/" + job.id;
          const write = ["workspace.create", "workspace.edit"].includes(job.operation);
          let started = false;
          let response;
          async function startOperation() {
            await api(action + "/start", { method: "POST", headers });
            started = true;
          }
          try {
            if (!write) await startOperation();
            const result = await runtime.execute(scope, {
              ...job.arguments, id: job.id, taskId: job.taskId, generation: job.generation,
              expiresAt: job.expiresAt, operation: job.operation, scope,
            }, {
              async confirmWrite(change) {
                const detail = change.current === undefined ? change.proposed
                  : "Current:\n" + change.current + "\n\nProposed:\n" + change.proposed;
                if (detail.length > 1500 || !panel) return false;
                const remaining = job.expiresAt - Date.now();
                if (remaining <= 0 || remaining > 120000) return false;
                const { response } = await dialog.showMessageBox(panel, {
                  title: `Fluxus · Task ${job.taskId} · Attempt ${job.generation}`,
                  type: "question", message: "Allow the agent to write " + change.path.join("/") + "?",
                  detail, buttons: ["Deny", "Allow this write"], defaultId: 0, cancelId: 0,
                  signal: AbortSignal.timeout(remaining),
                });
                if (response !== 1 || !panel) return false;
                await startOperation();
                return true;
              },
            });
            if (result.state === "unknown") response = { state: "unknown" };
            else if (write && result.state !== "completed") response = { state: "failed" };
            else response = { state: "succeeded", data: result };
          } catch {
            response = { state: write && started ? "unknown" : "failed" };
          }
          await api(action + "/result", { method: "POST", headers, body: JSON.stringify(response) });
          if (write && response.state === "succeeded") refreshExplorer(identity);
          return { operation: {
            id: job.id, capability: job.operation, state: response.state,
            path: Array.isArray(job.arguments.path) ? job.arguments.path.join("/") : "",
          }, pendingCount: Math.max(0, (pendingCount ?? 1) - 1) };
        }
        const previous = await runtime.permissions(scope);
        const permissions = { read: command.read === true, write: command.write === true };
        if ((permissions.read || permissions.write) && !await workspaces.locate(identity)) {
          throw new Error("Create the managed folder before granting agent access.");
        }
        const disabled = { read: false, write: false };
        await runtime.setGrant(scope, disabled);
        if (permissions.read || permissions.write) {
          if (!previous.read && !previous.write) {
            // A new managed grant must never receive work from an older folder binding.
            await api(route, { method: "PUT", headers, body: JSON.stringify(disabled) });
          }
        }
        await api(route, { method: "PUT", headers, body: JSON.stringify(permissions) });
        if (permissions.read || permissions.write) await runtime.setGrant(scope, permissions);
        refreshExplorer(identity);
        return {};
      }
      const root = await workspaces.locate(identity);
      if (!root) {
        if (command.action === "list") return { uninitialized: true };
        throw new Error("Initialize the managed folder first.");
      }
      switch (command.action) {
        case "list": return {
          ...(await workspaces.list(root, relative)), usage: await workspaces.usage(root),
          maxBytes: MAX_BYTES, maxEntries: MAX_ENTRIES, root, businessRoot: dirname(dirname(root)),
        };
        case "openProjectFolder": {
          if (await shell.openPath(root)) throw new Error("Windows Explorer could not open the project folder.");
          return {};
        }
        case "importInput": {
          const { canceled, filePaths } = await dialog.showOpenDialog(panel, {
            title: "Choose one project input (128 KiB or less)",
            properties: ["openFile"],
            filters: [{ name: "Text and data", extensions: ["txt", "md", "csv", "tsv", "json"] }],
          });
          if (canceled || !panel) return { canceled: true };
          const source = filePaths[0];
          const name = basename(source);
          if (![".txt", ".md", ".csv", ".tsv", ".json"].includes(extname(name).toLowerCase())) {
            throw new Error("Choose a TXT, Markdown, CSV, TSV or JSON input.");
          }
          const confirmed = await api("/auth/me");
          if (confirmed.user?.id !== user || !confirmed.businesses?.includes(business)) {
            throw new Error("Your workspace session changed. Select the project again.");
          }
          await api(route + "/" + project);
          const contents = await workspaces.preview(dirname(source), [name]);
          await workspaces.create(await workspaces.ensure(identity), ["inputs"], name, false, contents);
          return { name, canceled: false };
        }
        case "preview": return workspaces.snapshot(root, relative);
        case "applyText": return workspaces.applyText(
          root, relative, command.text, command.revision,
        );
        case "create":
          await workspaces.create(root, relative, command.name, command.directory === true);
          return {};
        case "rename":
          await workspaces.renameFile(root, relative, command.name);
          return {};
        case "exportInput": {
          const name = "project-goal-" + Date.now() + ".json";
          const data = { businessId: business, projectId: project, title: projectRecord.title,
            goal: projectRecord.goal };
          await workspaces.create(root, ["inputs"], name, false, JSON.stringify(data, null, 2));
          return { name };
        }
        case "exportReport": {
          const workflow = await api(route + "/" + project + "/workflow");
          if (workflow.phase !== "finalized" || !workflow.finalization?.report) {
            throw new Error("Finalize the project in Fluxus before exporting its report.");
          }
          const name = "final-report-" + Date.now() + ".json";
          const data = { businessId: business, projectId: project, briefId: workflow.briefId,
            report: workflow.finalization.report };
          await workspaces.create(root, ["reports"], name, false, JSON.stringify(data, null, 2));
          return { name };
        }
        case "export": {
          const response = await api(route + "/" + project + "/tasks?limit=200");
          if (response.total > response.items.length) throw new Error("This project is too large to export here.");
          const completed = response.items.filter(task => task.businessId === business
            && task.projectId === project && task.status === "completed");
          if (!completed.length) throw new Error("This project has no completed task results.");
          const artifact = JSON.stringify({
            businessId: business,
            projectId: project,
            exportedAt: new Date().toISOString(),
            results: completed.map(({ id, title, summary, ownerAgentId }) => ({
              taskId: id, title, summary, agentId: ownerAgentId,
            })),
          }, null, 2);
          const name = "completed-tasks-" + Date.now() + ".json";
          await workspaces.create(root, ["outputs"], name, false, artifact);
          return { name };
        }
        case "trash": {
          if (!Array.isArray(relative) || !relative.length) throw new Error("Choose a file.");
          const file = workspaces.target(root, relative);
          const original = await workspaces.checked(file);
          if (original.isDirectory() && (relative.length < 2 || !await workspaces.empty(file))) {
            throw new Error("Only empty folders inside a workspace section can be removed.");
          }
          const { response } = await dialog.showMessageBox(panel, {
            type: "warning", message: "Move this item to the Recycle Bin?",
            detail: relative.at(-1), buttons: ["Cancel", "Move to Recycle Bin"], defaultId: 0, cancelId: 0,
          });
          if (response === 1) {
            const recheck = await api("/auth/me");
            if (recheck.user?.id !== user || !recheck.businesses.includes(business)) {
              throw new Error("Your business session changed.");
            }
            await api(route + "/" + project);
            const info = await workspaces.checked(file);
            if (info.isDirectory() !== original.isDirectory() || info.dev !== original.dev || info.ino !== original.ino
              || info.mtimeMs !== original.mtimeMs || info.size !== original.size
              || (info.isDirectory() && !await workspaces.empty(file))) {
              throw new Error("The selected file changed. Refresh and try again.");
            }
            await shell.trashItem(file);
          }
          return { canceled: response !== 1 };
        }
        default: throw new Error("Unknown workspace request.");
      }
    } catch (error) {
      return { error: error.code ? "The local file operation could not be completed." : error.message };
    } finally { pending = false; }
  });

  main.on("closed", () => ipcMain.removeHandler(CHANNEL));
  return (scope = null) => {
    if (pending) return false;
    if (scope) requestedScope = scope;
    if (panel) {
      if (scope) panel.webContents.send("fluxus:workspace-scope");
      panel.show();
      panel.focus();
      return true;
    }
    panel = new BrowserWindow({
      parent: main, title: "Project workspace", width: 880, height: 680, autoHideMenuBar: true,
      webPreferences: {
        partition: "fluxus-workspace-panel", preload: join(__dirname, "workspace-preload.cjs"),
        sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      },
    });
    const contents = panel.webContents;
    contents.session.setPermissionRequestHandler((_contents, _permission, done) => done(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.on("will-frame-navigate", event => event.preventDefault());
    contents.on("will-redirect", event => event.preventDefault());
    contents.on("will-attach-webview", event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    panel.on("closed", () => { panel = null; requestedScope = null; });
    void panel.loadFile(PAGE).catch(() => panel?.close());
    return true;
  };
}

module.exports = { workspaceMenu };
