const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const PREVIEW_BYTES = 128 * 1024;
const SECTIONS = ["inputs", "outputs", "reports"];
const DEVICE = /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i;

function segment(name) {
  if (typeof name !== "string" || !name || name.length > 140 || /[<>:"/\\|?*\u0000-\u001f]/.test(name)
    || /[. ]$/.test(name) || DEVICE.test(name.split(".")[0].trimEnd())) {
    throw new Error("Enter one ordinary file or folder name.");
  }
  return name;
}

function equal(left, right) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function contains(root, candidate) {
  if (process.platform === "win32") return within(root.toLowerCase(), candidate.toLowerCase());
  return within(root, candidate);
}

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return !relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function isWindowsUserProfile(profile, userFolders) {
  return userFolders.some(folder => folder && path.isAbsolute(folder)
    && !folder.startsWith("\\\\") && !equal(folder, profile) && contains(folder, profile));
}

async function inspect(target, bigint = false) {
  const info = await fs.lstat(target, { bigint });
  if (info.isSymbolicLink() || !equal(target, await fs.realpath(target))
    || (!info.isDirectory() && (!info.isFile() || info.nlink !== (bigint ? 1n : 1)))) {
    throw new Error("Links and special files are outside the workspace.");
  }
  return info;
}

async function checked(target, bigint = false) {
  if (!path.isAbsolute(target) || target.startsWith("\\\\")) throw new Error("Select a local folder.");
  const parts = [];
  for (let cursor = target; ; cursor = path.dirname(cursor)) {
    parts.unshift(cursor);
    if (cursor === path.dirname(cursor)) break;
  }
  let info;
  for (const item of parts) info = await inspect(item, bigint);
  return info;
}

async function mkdirWithin(root, segments) {
  let directory = root;
  for (const name of segments) {
    await checked(directory);
    const next = path.join(directory, segment(name));
    try { await fs.mkdir(next); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (!(await checked(next)).isDirectory()) throw new Error("This workspace path is occupied.");
    directory = next;
  }
  return directory;
}

function groupKey(...parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

function revision(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matches(info, identity) {
  return info.ino !== 0n && String(info.dev) === identity?.[0] && String(info.ino) === identity?.[1];
}

function createWorkspaces(profile) {
  const editing = new Set();

  function keys(identity) {
    const business = groupKey(identity.origin, identity.user, identity.business);
    return { business, project: groupKey(business, identity.project) };
  }

  async function connect() {
    throw new Error("External folders are disabled. Use the managed Fluxus workspace.");
  }

  async function root(identity) {
    const ids = keys(identity);
    return mkdirWithin(profile, ["workspaces", ids.business, "projects", ids.project]);
  }

  async function locate(identity) {
    const ids = keys(identity);
    const directory = path.join(profile, "workspaces", ids.business, "projects", ids.project);
    try {
      await checked(directory);
      for (const section of SECTIONS) {
        if (!(await checked(path.join(directory, section))).isDirectory()) {
          throw new Error("This workspace path is occupied.");
        }
      }
      return directory;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async function ensure(identity) {
    const directory = await root(identity);
    for (const section of SECTIONS) {
      await mkdirWithin(directory, [section]);
    }
    return directory;
  }

  function target(root, relative = []) {
    if (!Array.isArray(relative) || relative.length > 24) throw new Error("Invalid workspace path.");
    const candidate = path.join(root, ...relative.map(segment));
    if (!contains(root, candidate)) throw new Error("Invalid workspace path.");
    return candidate;
  }

  async function usage(root, maxEntries = MAX_ENTRIES) {
    let entries = 0;
    let bytes = 0;
    const directories = [root];
    while (directories.length) {
      const directory = directories.pop();
      await checked(directory);
      for await (const entry of await fs.opendir(directory)) {
        if (++entries > maxEntries) return { bytes, entries, bounded: false };
        const child = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        const info = await inspect(child).catch(() => null);
        if (!info) continue;
        if (info.isDirectory()) directories.push(child);
        else bytes += info.size;
      }
    }
    return { bytes, entries, bounded: true };
  }

  async function list(root, relative) {
    const directory = target(root, relative);
    await checked(directory);
    const entries = [];
    for await (const entry of await fs.opendir(directory)) {
      if (entries.length >= 500) return { entries, truncated: true };
      if (entry.isSymbolicLink()) continue;
      try {
        const info = await inspect(path.join(directory, segment(entry.name)));
        entries.push({ name: entry.name, directory: info.isDirectory(), bytes: info.size });
      } catch { /* Unsupported entry remains outside the explorer. */ }
    }
    return { entries, truncated: false };
  }

  async function preview(root, relative) {
    const file = target(root, relative);
    const info = await checked(file, true);
    if (!info.isFile() || info.size > PREVIEW_BYTES) throw new Error("Preview supports small text files only.");
    const handle = await fs.open(file, "r");
    try {
      const opened = await handle.stat({ bigint: true });
      const named = await checked(file, true);
      if (!opened.isFile() || !opened.ino || opened.ino !== info.ino || opened.dev !== info.dev
        || opened.ino !== named.ino || opened.dev !== named.dev || opened.nlink !== 1n) {
        throw new Error("The file changed. Refresh and try again.");
      }
      const buffer = Buffer.alloc(PREVIEW_BYTES + 1);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead > PREVIEW_BYTES || buffer.subarray(0, bytesRead).includes(0)) {
        throw new Error("Preview supports small text files only.");
      }
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytesRead));
    } finally { await handle.close(); }
  }

  async function create(root, relative, name, directory, content = "", beforePublish) {
    const allocation = await usage(root);
    if (!allocation.bounded || allocation.entries >= MAX_ENTRIES
      || allocation.bytes >= MAX_BYTES || allocation.bytes + Buffer.byteLength(content) > MAX_BYTES) {
      throw new Error("The workspace storage limit has been reached.");
    }
    const parent = target(root, relative);
    await checked(parent);
    const item = path.join(parent, segment(name));
    if (directory) return fs.mkdir(item);
    if (!content) return fs.writeFile(item, "", { flag: "wx" });
    // Publish the fully written file without replacing an existing destination.
    const staged = path.join(parent, `.fluxus-${randomUUID()}.tmp`);
    const handle = await fs.open(staged, "wx", 0o600);
    try {
      await fs.writeFile(handle, content);
      await handle.sync();
      await checked(parent);
      if (beforePublish) {
        const info = await handle.stat({ bigint: true });
        const base = await checked(root, true);
        await beforePublish({
          staged: path.basename(staged), revision: revision(content),
          file: [String(info.dev), String(info.ino)], root: [String(base.dev), String(base.ino)],
        });
      }
      await fs.link(staged, item);
    } finally {
      await handle.close();
      await fs.unlink(staged);
    }
  }

  async function recoverCreate(root, relative, publication) {
    if (!/^\.fluxus-[0-9a-f-]{36}\.tmp$/.test(publication.staged)) return false;
    const file = target(root, relative);
    const parent = path.dirname(file);
    const staged = path.join(parent, publication.staged);
    await checked(parent);
    const base = await checked(root, true);
    if (!matches(base, publication.root)) return false;
    const named = await fs.lstat(file, { bigint: true });
    if (!matches(named, publication.file) || !named.isFile() || named.size > PREVIEW_BYTES) return false;
    const handle = await fs.open(file, "r");
    try {
      const opened = await handle.stat({ bigint: true });
      if (!matches(opened, publication.file) || opened.nlink !== named.nlink) return false;
      const buffer = Buffer.alloc(PREVIEW_BYTES + 1);
      const { bytesRead } = await handle.read(buffer);
      if (revision(buffer.subarray(0, bytesRead)) !== publication.revision) return false;
    } finally { await handle.close(); }
    const temporary = await fs.lstat(staged, { bigint: true }).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!temporary) return named.nlink === 1n;
    if (!temporary.isFile() || temporary.nlink !== 2n || named.nlink !== 2n
      || !matches(temporary, publication.file)) return false;
    await fs.unlink(staged);
    return true;
  }

  async function snapshot(root, relative) {
    const text = await preview(root, relative);
    return { text, revision: revision(text) };
  }

  async function applyText(root, relative, text, expectedRevision) {
    if (typeof text !== "string" || Buffer.byteLength(text) > PREVIEW_BYTES || text.includes("\u0000")) {
      throw new Error("Only small UTF-8 text files can be edited.");
    }
    const file = target(root, relative);
    const key = process.platform === "win32" ? file.toLowerCase() : file;
    if (editing.has(key)) throw new Error("This file is being edited. Reopen it before saving.");
    editing.add(key);
    try { return await replaceText(root, relative, file, text, expectedRevision); }
    finally { editing.delete(key); }
  }

  async function replaceText(root, relative, file, text, expectedRevision) {
    const current = await snapshot(root, relative);
    if (expectedRevision !== current.revision) throw new Error("The file changed. Reopen it before saving.");
    const allocation = await usage(root);
    if (!allocation.bounded || allocation.bytes - Buffer.byteLength(current.text) + Buffer.byteLength(text) > MAX_BYTES) {
      throw new Error("The workspace storage limit has been reached.");
    }
    const temp = path.join(path.dirname(file), `.fluxus-${randomUUID()}.tmp`);
    await fs.writeFile(temp, text, { flag: "wx" });
    try {
      if ((await snapshot(root, relative)).revision !== expectedRevision) {
        throw new Error("The file changed. Reopen it before saving.");
      }
      await fs.rename(temp, file);
    } finally {
      await fs.unlink(temp).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
    return snapshot(root, relative);
  }

  async function renameFile(root, relative, name) {
    if (!relative?.length) throw new Error("Choose a file.");
    const from = target(root, relative);
    const to = target(root, [...relative.slice(0, -1), name]);
    const info = await checked(from);
    if (info.isDirectory()) {
      if (relative.length < 2) throw new Error("The standard workspace sections cannot be renamed.");
      // Windows rename does not replace an existing destination directory.
      if (process.platform !== "win32") throw new Error("Folder rename requires Windows.");
      await fs.rename(from, to);
      return;
    }
    await fs.link(from, to);
    await fs.unlink(from);
  }

  async function empty(directory) {
    const handle = await fs.opendir(directory);
    try { return await handle.read() === null; }
    finally { await handle.close(); }
  }

  return {
    connect, ensure, locate, list, preview, usage, create, recoverCreate, renameFile, target, checked, empty,
    snapshot, applyText,
  };
}

module.exports = { createWorkspaces, isWindowsUserProfile, MAX_BYTES, MAX_ENTRIES };
