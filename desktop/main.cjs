const { app, BrowserWindow, dialog, ipcMain, Menu, session } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { applicationOrigin, isAppPage } = require("./origin.cjs");
const { workspaceMenu } = require("./workspace-window.cjs");

function createWindow(origin) {
  const clientSession = session.fromPartition("persist:fluxus-desktop");
  clientSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  clientSession.setPermissionCheckHandler(() => false);
  clientSession.on("will-download", (event) => event.preventDefault());
  const settingsFile = join(app.getPath("userData"), "desktop-settings.json");
  let wasMaximized = false;
  try {
    wasMaximized = JSON.parse(readFileSync(settingsFile, "utf8")).maximized === true;
  } catch {
    // A new or unreadable profile opens with the normal window size.
  }
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 540,
    icon: join(__dirname, "fluxus.ico"),
    webPreferences: {
      session: clientSession,
      preload: join(__dirname, "project-preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  if (wasMaximized) window.maximize();

  const guardNavigation = (event, destination) => {
    const url = typeof destination === "string" ? destination : event.url;
    if (!isAppPage(url, origin)) event.preventDefault();
  };
  const contents = window.webContents;
  contents.on("will-frame-navigate", guardNavigation);
  contents.on("will-redirect", guardNavigation);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));

  async function openFluxus() {
    while (!window.isDestroyed()) {
      try {
        await window.loadURL(origin);
        return;
      } catch {
        if (window.isDestroyed()) return;
        const { response } = await dialog.showMessageBox(window, {
          type: "warning",
          title: "Fluxus could not connect",
          message: "The configured Fluxus workspace is unavailable.",
          detail: "Check your connection and the workspace address.",
          buttons: ["Retry", "Close"],
          cancelId: 1,
        });
        if (response !== 0) {
          window.close();
          return;
        }
      }
    }
  }

  const openWorkspace = workspaceMenu(window, origin, clientSession, app.getPath("userData"));
  const openChannel = "fluxus:open-project-workspace";
  const id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
  ipcMain.handle(openChannel, (event, businessId, projectId) => {
    if (event.sender !== contents || !event.senderFrame || event.senderFrame !== contents.mainFrame
      || !isAppPage(event.senderFrame.url, origin)
      || typeof businessId !== "string" || !id.test(businessId)
      || typeof projectId !== "string" || !id.test(projectId)) return false;
    return openWorkspace({ business: businessId, project: projectId });
  });
  window.once("closed", () => ipcMain.removeHandler(openChannel));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Fluxus", submenu: [
      { label: "Reload workspace", accelerator: "CmdOrCtrl+R", click: () => contents.reload() },
      { label: "Project workspace…", click: () => openWorkspace() },
      { role: "quit" },
    ] },
    { role: "editMenu" },
  ]));
  window.on("close", () => {
    try {
      writeFileSync(settingsFile, JSON.stringify({ maximized: window.isMaximized() }), "utf8");
    } catch {
      // A read-only profile can still close normally.
    }
  });
  void openFluxus();
}

app.on("window-all-closed", () => app.quit());
if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(() => {
  try {
    const origin = applicationOrigin(
      app.isPackaged ? require("./package.json").fluxusOrigin : process.env.FLUXUS_DESKTOP_ORIGIN,
    );
    createWindow(origin);
  } catch {
    dialog.showErrorBox("Fluxus setup", "This application needs a configured HTTPS LIVE workspace.");
    app.quit();
  }
});
