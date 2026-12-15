"use strict";
const get = (id) => document.getElementById(id);
const business = get("business");
const project = get("project");
const panel = get("fileWorkspace");
const feedback = get("feedback");
let device = null;
let connectedScope = null;
let polling = false;
let relative = [];
let selected = null;
let snapshot = null;
let pending = false;

function options(select, items, label) {
  const current = select.value;
  select.replaceChildren(new Option(label, ""), ...items.map(item => new Option(item.name ?? item.title, item.id)));
  if (items.some(item => item.id === current)) select.value = current;
}

async function call(action, data = {}) {
  const result = await window.workspace.request({
    action, business: business.value, project: project.value, relative, ...data,
  });
  if (result.error) throw new Error(result.error);
  return result;
}

async function perform(callback) {
  if (pending) return;
  pending = true;
  feedback.textContent = "";
  business.disabled = project.disabled = true;
  panel.inert = true;
  get("runtimeRegister").disabled = get("runtimeRevoke").disabled = true;
  get("runtimePermissions").inert = true;
  try { await callback(); }
  catch (error) { feedback.textContent = error.message; }
  finally {
    pending = false;
    business.disabled = project.disabled = false;
    panel.inert = false;
    get("runtimeRegister").disabled = !business.value || Boolean(device?.lastSeenAt);
    get("runtimeRevoke").disabled = !device;
    get("runtimeConnect").disabled = !(project.value && device && !device.revoked && device.lastSeenAt);
    get("runtimePermissions").inert = false;
  }
}

function clearPreview() {
  selected = null;
  snapshot = null;
  get("edit").disabled = true;
  get("editForm").hidden = true;
  get("preview").hidden = true;
  get("previewText").textContent = "";
}

async function list() {
  clearPreview();
  panel.hidden = true;
  get("initializeWorkspace").hidden = true;
  if (!project.value) return;
  const result = await call("list");
  if (result.uninitialized) {
    get("initializeWorkspace").hidden = false;
    return;
  }
  get("workspaceRoot").textContent = result.root;
  get("businessRoot").textContent = result.businessRoot;
  get("path").textContent = relative.length ? relative.join(" / ") : "Files";
  get("up").disabled = relative.length === 0;
  get("folderActions").hidden = relative.length < 2;
  get("folderName").value = relative.at(-1) ?? "";
  const { usage, maxBytes, maxEntries } = result;
  const mb = (bytes) => (bytes / 1024 / 1024).toFixed(2);
  get("usage").textContent = usage.bounded
    ? `${mb(usage.bytes)} / ${mb(maxBytes)} MiB · ${usage.entries} / ${maxEntries} entries`
    : "Workspace entry limit exceeded.";
  const rows = result.entries.sort((a, b) => Number(b.directory) - Number(a.directory)
    || a.name.localeCompare(b.name));
  get("files").replaceChildren(...rows.map(entry => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    const type = entry.name.includes(".") ? entry.name.split(".").at(-1).toUpperCase() : "File";
    button.textContent = entry.directory ? `${entry.name}/` : `${entry.name} · ${type} · ${entry.bytes} B`;
    button.onclick = () => perform(async () => {
      const itemPath = [...relative, entry.name];
      if (entry.directory) {
        relative = itemPath;
        await list();
      } else {
        clearPreview();
        selected = itemPath;
        get("renameName").value = entry.name;
        get("preview").hidden = false;
        get("previewTitle").textContent = itemPath.join("/");
        snapshot = await call("preview", { relative: itemPath });
        get("previewText").textContent = snapshot.text || "Empty file.";
        get("edit").disabled = false;
      }
    });
    item.append(button);
    return item;
  }));
  if (result.truncated) feedback.textContent = "Only the first 500 entries are shown.";
  panel.hidden = false;
}

async function runtimeStatus() {
  device = null;
  const form = get("runtimePermissions");
  form.hidden = true;
  if (business.value) ({ device } = await call("runtimeStatus"));
  get("runtimeStatus").textContent = device?.revoked
    ? "Device revoked. Remove this registration before enrolling again."
    : device?.lastSeenAt
      ? `Registered device · ${device.id.slice(0, 8)} · Last check ${new Date(device.lastSeenAt).toLocaleString()}.`
      : business.value ? "No active device registration. Agent operation delivery is unavailable."
        : "Choose a business to manage this desktop.";
  if (project.value && device?.lastSeenAt && !device.revoked) {
    const permissions = await call("runtimePermissions");
    get("runtimeRead").checked = permissions.read;
    get("runtimeWrite").checked = permissions.write;
    get("savedPermissions").textContent =
      `Saved on this device · Read ${permissions.read ? "allowed" : "off"} · Confirmed writes ${permissions.write ? "allowed" : "off"}`;
    get("revokeProjectAccess").disabled = !permissions.read && !permissions.write;
    form.hidden = false;
    const { history } = await call("runtimeHistory");
    renderHistory(history);
  } else {
    renderHistory([]);
  }
}

function renderHistory(history) {
  get("recoveryHelp").hidden = !history.some(operation => operation.recovery === "manual");
  get("runtimeHistory").replaceChildren(...history.map(operation => {
    const event = document.createElement("li");
    event.textContent = `${operation.capability} · task ${operation.taskId} · attempt ${operation.generation} · ${operation.state}`;
    if (operation.recovery === "verified") event.textContent += " · Local file verified. Server outcome remains unknown.";
    if (operation.recovery === "manual") event.textContent += " · Review required before retrying.";
    return event;
  }));
}

async function loadProjects(selectedProject) {
  panel.hidden = true;
  relative = [];
  const result = business.value ? await call("projects") : { projects: [] };
  options(project, result.projects, "Select a project");
  if (selectedProject && result.projects.some(item => item.id === selectedProject)) {
    project.value = selectedProject;
  }
  await list();
  await runtimeStatus();
}

function refresh(useRequestedScope = false) {
  return perform(async () => {
    panel.hidden = true;
    const result = await call("businesses");
    options(business, result.businesses, "Select a business");
    const selection = useRequestedScope ? result.selection : null;
    if (selection && result.businesses.some(item => item.id === selection.business)) {
      business.value = selection.business;
    }
    await loadProjects(selection?.project);
  });
}

business.onchange = () => perform(() => loadProjects());
project.onchange = () => perform(async () => { relative = []; await list(); await runtimeStatus(); });
for (const action of ["runtimeRegister", "runtimeRevoke"]) {
  get(action).onclick = () => perform(async () => { await call(action); await runtimeStatus(); });
}
get("runtimePermissions").onsubmit = event => {
  event.preventDefault();
  const revoke = event.submitter?.value === "revoke";
  void perform(async () => {
    const read = !revoke && get("runtimeRead").checked;
    const write = !revoke && get("runtimeWrite").checked;
    await call("runtimeGrant", { read, write });
    if (!read && !write && connectedScope) stopRuntime();
    await runtimeStatus();
    feedback.textContent = revoke ? "Project access revoked." : "Saved this device’s workspace permissions.";
  });
};
get("openProjectFolder").onclick = () => perform(() => call("openProjectFolder"));
get("initializeManaged").onclick = () => perform(async () => {
  await call("initialize");
  await list();
  await runtimeStatus();
  feedback.textContent = "Managed folder ready. Agent file permissions are separate.";
});
get("selectManaged").onclick = () => perform(async () => {
  const result = await call("selectManaged");
  if (!result.canceled) feedback.textContent = "This project's managed folder is selected.";
});
get("openConversation").onclick = () => perform(() => call("openConversation"));
get("importInput").onclick = () => perform(async () => {
  const result = await call("importInput");
  if (result.canceled) return;
  relative = ["inputs"];
  await list();
  feedback.textContent = `Added locally as inputs/${result.name}. Reference this path in the project instructions.`;
});
function stopRuntime() {
  connectedScope = null;
  get("runtimeConnect").textContent = "Start project runtime";
  get("runtimeDelivery").textContent = "Runtime disconnected.";
}
get("runtimeConnect").onclick = () => {
  if (connectedScope) { stopRuntime(); return; }
  connectedScope = { business: business.value, project: project.value };
  get("runtimeConnect").textContent = "Stop project runtime";
  get("runtimeDelivery").textContent = "Waiting for a project operation…";
};
setInterval(async () => {
  if (!connectedScope || pending || polling) return;
  if (business.value !== connectedScope.business || project.value !== connectedScope.project) {
    stopRuntime();
    return;
  }
  const scope = connectedScope;
  polling = true;
  try {
    const { operation, pendingCount } = await call("runtimePoll", scope);
    if (connectedScope !== scope) return;
    get("runtimeDelivery").textContent = `Runtime connected · ${pendingCount ?? 0} queued.`;
    if (operation) {
      const event = document.createElement("li");
      event.textContent = `${operation.capability} · ${operation.path || "project"} · ${operation.state}`;
      get("runtimeHistory").prepend(event);
      if (get("runtimeHistory").children.length > 10) get("runtimeHistory").lastElementChild.remove();
    }
  } catch (error) {
    if (connectedScope === scope) get("runtimeDelivery").textContent = error.message;
  } finally { polling = false; }
}, 1500);
get("refresh").onclick = refresh;
get("up").onclick = () => perform(async () => { relative = relative.slice(0, -1); await list(); });
for (const [action, section] of [["export", "outputs"], ["exportInput", "inputs"], ["exportReport", "reports"]]) {
  get(action).onclick = () => perform(async () => {
    const { name } = await call(action);
    relative = [section];
    await list();
    feedback.textContent = "Exported " + name;
  });
}

get("folderRename").onsubmit = event => {
  event.preventDefault();
  void perform(async () => {
    const name = get("folderName").value;
    await call("rename", { name });
    relative = [...relative.slice(0, -1), name];
    await list();
  });
};
get("folderTrash").onclick = () => perform(async () => {
  const result = await call("trash");
  if (!result.canceled) relative = relative.slice(0, -1);
  await list();
  feedback.textContent = result.canceled ? "Removal canceled." : "Moved to the Recycle Bin.";
});
get("create").onsubmit = event => {
  event.preventDefault();
  void perform(async () => {
    await call("create", { name: get("name").value, directory: event.submitter.value === "folder" });
    get("name").value = "";
    await list();
  });
};
get("rename").onsubmit = event => {
  event.preventDefault();
  if (!selected) return;
  void perform(async () => {
    await call("rename", { relative: selected, name: get("renameName").value });
    await list();
  });
};
get("edit").onclick = () => {
  if (!snapshot || !selected) return;
  get("proposed").value = snapshot.text;
  get("editForm").hidden = false;
  get("proposed").focus();
};
get("editForm").onsubmit = event => {
  event.preventDefault();
  if (!snapshot || !selected) return;
  void perform(async () => {
    snapshot = await call("applyText", {
      relative: selected, revision: snapshot.revision, text: get("proposed").value,
    });
    get("previewText").textContent = snapshot.text || "Empty file.";
    get("editForm").hidden = true;
    feedback.textContent = "Saved text edit.";
  });
};
get("trash").onclick = () => {
  if (selected) void perform(async () => {
    const result = await call("trash", { relative: selected });
    await list();
    feedback.textContent = result.canceled ? "Removal canceled." : "Moved to the Recycle Bin.";
  });
};
window.workspace.onScopeChanged(() => void refresh(true));
void refresh(true);
