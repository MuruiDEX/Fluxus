const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("workspace", {
  request: command => ipcRenderer.invoke("fluxus:local-workspace", command),
  onScopeChanged: callback => ipcRenderer.on("fluxus:workspace-scope", () => callback()),
});
