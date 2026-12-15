const { WebContentsView, ipcMain, shell, dialog } = require("electron");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { isAppPage } = require("./origin.cjs");
const { isWindowsUserProfile } = require("./workspaces.cjs");

const page = join(__dirname, "explorer.html");
const id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const supported = /\.(md|txt|csv|json)$/i;
const sections = ["inputs", "outputs", "reports"];
const same = (a,b) => a && b && a.user === b.user && a.business === b.business && a.project === b.project;

function installExplorer({ main, origin, profile, api, devices, workspaces, runtime }) {
  const host = main.webContents;
  let active;
  const matches = project => {
    if (host.isDestroyed() || !isAppPage(host.getURL(), origin)) return false;
    const url = new URL(host.getURL());
    return url.pathname === "/projects/new" && url.searchParams.get("project") === project;
  };
  function close() {
    if (!active) return;
    const { view } = active;
    active = null;
    if (!main.isDestroyed()) main.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
  function layout() {
    if (!active) return;
    const [width, height] = main.getContentSize();
    const size = Math.min(490, Math.round(width * 0.56));
    active.view.setBounds({ x: width - size, y: 0, width: size, height });
  }
  main.on("resize", layout);
  host.on("did-start-navigation", (_event, _url, _inPlace, mainFrame) => {
    if (mainFrame !== false) close();
  });
  main.once("closed", () => {
    close();
    ipcMain.removeHandler("fluxus:explore");
    ipcMain.removeHandler("fluxus:local-explorer");
  });

  async function scope({business, project}) {
    if (![business,project].every(v => typeof v === "string" && id.test(v)) || !matches(project)
      || process.platform !== "win32" || !isWindowsUserProfile(profile,[process.env.APPDATA,process.env.LOCALAPPDATA])) throw Error();
    await workspaces.checked(profile);
    const me = await api("/auth/me");
    if (!me.user?.id || !me.businesses.includes(business)) throw Error();
    const record = await api("/businesses/" + business + "/projects/" + project);
    if (record.businessId !== business || record.id !== project || !matches(project)) throw Error();
    return { business, project, user: me.user.id, origin };
  }

  ipcMain.handle("fluxus:explore", async (event, request) => {
    if (event.sender !== host || event.senderFrame !== host.mainFrame) return false;
    try {
      const identity = await scope(request);
      if (request.path !== undefined && (!Array.isArray(request.path) || request.path.length > 8 ||
        request.path.some(part => typeof part !== "string" || part.length > 255))) return false;
      close();
      const view = new WebContentsView({webPreferences:{
        sandbox:true, contextIsolation:true, nodeIntegration:false, webSecurity:true,
        partition:"fluxus-explorer", preload:join(__dirname,"explorer-preload.cjs"),
      }});
      const contents = view.webContents;
      contents.session.setPermissionRequestHandler((_c,_p,cb)=>cb(false));
      contents.setWindowOpenHandler(()=>({action:"deny"}));
      contents.on("will-navigate", e=>e.preventDefault());
      contents.on("will-attach-webview", e=>e.preventDefault());
      active = { identity, view, path:request.path };
      main.contentView.addChildView(view);
      layout();
      await contents.loadFile(page);
      return true;
    } catch { return false; }
  });

  async function access(identity) {
    const device = await devices.read(identity.user, identity.business);
    if (!device) return null;
    const registered = await api("/businesses/" + identity.business + "/runtime/devices");
    if (!registered.some(row=>row.id === device.id && !row.revoked)) return null;
    const owner = { ...identity, device:device.id };
    return {owner, permissions:await runtime.permissions(owner)};
  }

  ipcMain.handle("fluxus:local-explorer", async (event, action, parts = [], revision) => {
    const current = active;
    if (!current || event.sender !== current.view.webContents ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pathToFileURL(page).href) return {error:"Unavailable"};
    if (action === "close") { close(); return {}; }
    try {
      const identity = await scope(current.identity);
      if (!same(identity,current.identity) || current !== active) throw Error();
      const root = await workspaces.locate(identity);
      if (!root) return {error:"Initialize this project in Project workspace."};
      if (action === "status") {
        const permission = await access(identity);
        return { permissions:permission?.permissions ?? null, path:current.path };
      }
      if (!Array.isArray(parts) || parts.length > 8 || (parts.length && !sections.includes(parts[0])) ||
          parts.some(p=>typeof p !== "string" || p.startsWith("."))) throw Error();
      const target = workspaces.target(root,parts);
      if (action === "list") {
        const data = await workspaces.list(root,parts);
        return { ...data, entries:data.entries.filter(e=>!e.name.startsWith(".") &&
          (parts.length || sections.includes(e.name))) };
      }
      if (action === "folder") {
        if (!(await workspaces.checked(target)).isDirectory()) throw Error();
        if (await shell.openPath(target)) throw Error();
        return {};
      }
      if (parts.length < 2 || !supported.test(parts.at(-1))) throw Error();
      const snapshot = await workspaces.snapshot(root,parts);
      if (action === "preview") return snapshot;
      if (!["open","attach"].includes(action) || snapshot.revision !== revision) throw Error();
      const attach = action === "attach";
      const {response} = await dialog.showMessageBox(main, {
        message: attach ? "Share this file with the conversation?" : "Open with the default Windows application?",
        detail: parts.join("/") + (attach ? "\nThe content enters the composer. Sending shares it with the selected model." : ""),
        buttons:["Cancel",attach ? "Attach once" : "Open file"], defaultId:0, cancelId:0,
      });
      if (response !== 1) return {canceled:true};
      if (!same(identity,await scope(identity)) || current !== active || await workspaces.locate(identity) !== root) throw Error();
      if (attach) {
        const grant = await access(identity);
        if (!grant?.permissions.read) return {error:"Enable project read access in Project workspace."};
        const file = await runtime.attachment(grant.owner,parts,revision);
        if (current !== active || !matches(identity.project)) throw Error();
        host.send("fluxus:attachment",{ business:identity.business,project:identity.project,
          attachment:{path:parts, text:file.text, revision:file.revision} });
        close();
      } else {
        if ((await workspaces.snapshot(root,parts)).revision !== revision || await shell.openPath(target)) throw Error();
      }
      return {};
    } catch {
      return {error:"File or access changed. Refresh and check project permissions and file size."};
    }
  });
  return identity => {
    if (same(active?.identity,identity)) active.view.webContents.send("fluxus:refresh-explorer");
  };
}

module.exports = { installExplorer };
