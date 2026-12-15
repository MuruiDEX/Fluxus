const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fluxusDesktop", {
  explore: (business, project, path) => ipcRenderer.invoke("fluxus:explore", { business, project, path }),
  onAttachment: (listener) => {
    const receive = (_event, data) => listener(data);
    ipcRenderer.on("fluxus:attachment", receive);
    return () => ipcRenderer.removeListener("fluxus:attachment", receive);
  },
  openProjectWorkspace: (businessId, projectId) =>
    ipcRenderer.invoke("fluxus:open-project-workspace", businessId, projectId),
});
