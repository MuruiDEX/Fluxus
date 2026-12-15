"use strict";
const el = id => document.getElementById(id);
const request = window.files.request;
let selected = [], directory = [], revision, canRead = false, generation = 0;
const expanded = new Set();
function reset() {
  revision = null;
  el("open").disabled = el("attach").disabled = true;
  el("preview").textContent = "";
  el("notice").textContent = "";
}
async function select(parts) {
  const ticket = ++generation;
  selected = parts;
  directory = parts.slice(0,-1);
  reset();
  el("name").textContent = parts.join("/");
  for (const item of el("tree").querySelectorAll("button[data-path]"))
    item.setAttribute("aria-current",String(item.dataset.path === parts.join("/")));
  if (!/\.(txt|md|json|csv)$/i.test(parts.at(-1))) {
    el("notice").textContent = "Unsupported format. Select Markdown, TXT, JSON or CSV.";
    return;
  }
  const result = await request("preview",parts);
  if (generation !== ticket) return;
  if (result.error) { el("notice").textContent = result.error; return; }
  revision = result.revision;
  let text = result.text;
  if (/\.json$/i.test(parts.at(-1))) {
    try { text = JSON.stringify(JSON.parse(text),null,2); }
    catch { el("notice").textContent = "Invalid JSON. Showing original text."; }
  }
  el("preview").textContent = text;
  el("open").disabled = false;
  const size = new TextEncoder().encode(result.text).length;
  el("attach").disabled = !canRead || !size || size > 16384 || result.text.length > 6000;
  if (size > 16384 || result.text.length > 6000) el("notice").textContent = "Preview only. File exceeds attachment limit.";
}
async function list(parts, container) {
  const data = await request("list",parts);
  if (data.error) {container.textContent=data.error;return;}
  const items=data.entries.sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name));
  for (const item of items) {
    const next=[...parts,item.name], key=next.join("/");
    const button=document.createElement("button");
    container.append(button);
    if (!item.directory) {
      button.textContent=item.name+" · "+item.bytes+" B";
      button.dataset.path=key;
      button.onclick=()=>select(next);
      continue;
    }
    const branch=document.createElement("div");
    container.append(branch);
    async function render() {
      const open=expanded.has(key);
      button.textContent=(open?"▾  ":"▸  ")+item.name;
      button.setAttribute("aria-expanded",String(open));
      branch.hidden=!open;
      if (open && !branch.childNodes.length) await list(next,branch);
    }
    button.onclick=()=>{
      if (expanded.has(key)) { expanded.delete(key); directory=parts; }
      else { expanded.add(key); directory=next; }
      void render();
    };
    await render();
  }
  if (!items.length) container.append("Empty folder");
  if (data.truncated) container.append("First 500 entries shown");
}
async function refresh() {
  ++generation;
  reset();
  const tree=el("tree");
  tree.replaceChildren();
  const info=await request("status");
  if (info.error) {el("status").textContent=info.error;return;}
  const grant=info.permissions;
  canRead=!!grant?.read;
  el("status").textContent="Local folder connected · "+(grant ?
    "Runtime read "+(canRead?"on":"off")+" · Write proposals "+(grant.write?"on":"off") :
    "Runtime not enrolled");
  if (!selected.length && Array.isArray(info.path)) selected=info.path;
  for (let i=1;i<selected.length;i++) expanded.add(selected.slice(0,i).join("/"));
  await list([],tree);
  if (selected.length) await select(selected);
  else el("preview").textContent="Preview Markdown, TXT, JSON or CSV up to 128 KiB. No folder is uploaded.";
}
for (const action of ["open","folder","attach","close"]) el(action).onclick=async()=>{
  const result=await request(action,action==="folder"?directory:selected,revision);
  if (result.error) el("notice").textContent=result.error;
};
el("refresh").onclick=refresh;
window.files.refresh(refresh);
void refresh();
