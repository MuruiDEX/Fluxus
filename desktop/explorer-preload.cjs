const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("files", {
  request:(action, parts, revision)=>ipcRenderer.invoke("fluxus:local-explorer",action,parts,revision),
  refresh:fn=>ipcRenderer.on("fluxus:refresh-explorer",()=>fn()),
});
