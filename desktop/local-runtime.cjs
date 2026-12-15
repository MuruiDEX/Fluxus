const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createWorkspaces } = require("./workspaces.cjs");

const OPERATIONS = new Set(["workspace.list", "workspace.read", "workspace.search",
  "workspace.create", "workspace.edit", "workspace.diff"]);
const WRITES = new Set(["workspace.create", "workspace.edit"]);
const MAX_TEXT = 16 * 1024;
const MAX_AGE_MS = 120_000;
const MAX_WRITES = 5_000;
const KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SECTION = new Set(["inputs", "outputs", "reports"]);
const REV = /^[a-f0-9]{64}$/i;
const SAFE_FILE = /\.(txt|md|csv|json|tsv)$/i;
const digest = value => createHash("sha256").update(value).digest("hex");

function scope(input) {
  const { origin, user, business, project, device } = input;
  const parsed = URL.parse(origin);
  if (parsed?.protocol !== "https:" || parsed.origin !== origin
    || ![user, business, project, device].every(value => typeof value === "string" && KEY.test(value))) {
    throw new Error("Invalid runtime scope.");
  }
  return { origin, user, business, project, device };
}

function runtimePath(parts, file = false) {
  if (!Array.isArray(parts) || parts.length > 8 || (parts.length && !SECTION.has(parts[0]))
    || parts.some(p => typeof p !== "string" || p.startsWith("."))
    || (file && (parts.length < 2 || !SAFE_FILE.test(parts.at(-1))))) {
    throw new Error("Select an allowed workspace-relative text path.");
  }
  return parts;
}

function commandFor(job) {
  if (!OPERATIONS.has(job.operation)) throw new Error("Unsupported workspace operation.");
  const file = !["workspace.list", "workspace.search"].includes(job.operation);
  const relative = runtimePath(job.path, file);
  const command = { operation: job.operation, path: relative };
  if (WRITES.has(job.operation) || job.operation === "workspace.diff") {
    if (typeof job.text !== "string" || Buffer.byteLength(job.text) > MAX_TEXT || job.text.includes("\u0000")) {
      throw new Error("Workspace changes must be bounded UTF-8 text.");
    }
    command.text = job.text;
  }
  if (job.operation === "workspace.edit") {
    if (typeof job.revision !== "string" || !REV.test(job.revision)) throw new Error("A base revision is required.");
    command.revision = job.revision.toLowerCase();
  }
  if (job.operation === "workspace.search") {
    if (typeof job.query !== "string" || !job.query.trim() || job.query.length > 160) {
      throw new Error("Enter a bounded search query.");
    }
    command.query = job.query;
  }
  return command;
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function persist(file, object, { exclusive = false } = {}) {
  const destination = exclusive ? file : file + "." + randomUUID();
  const handle = await fs.open(destination, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(object));
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (!exclusive) await fs.rename(destination, file);
}

function createLocalRuntime(profile, workspaces = createWorkspaces(profile), now = Date.now) {
  const state = path.join(profile, "local-runtime");
  const grants = path.join(state, "grants");
  const journal = path.join(state, "operations");
  const setUp = async () => {
    for (const dir of [state, grants, journal]) {
      try { await fs.mkdir(dir); } catch (error) { if (error.code !== "EEXIST") throw error; }
      await workspaces.checked(dir);
    }
  };
  const grantPath = owner => path.join(grants, digest(JSON.stringify(owner)) + ".json");
  async function rootIdentity(root) {
    const info = await workspaces.checked(root, true);
    if (!info.isDirectory() || !info.ino) throw new Error("Managed workspace identity is unavailable.");
    return `${info.dev}:${info.ino}`;
  }

  // Call only from a trusted desktop action after user consent.
  async function setGrant(identity, permissions) {
    const owner = scope(identity);
    await setUp();
    const file = grantPath(owner);
    if (!permissions.read && !permissions.write) {
      await persist(file, { revoked: true });
      return;
    }
    const root = await workspaces.ensure(owner);
    await persist(file, { root, rootIdentity: await rootIdentity(root),
      read: permissions.read === true, write: permissions.write === true,
      grantId: randomUUID() });
  }

  async function authorize(owner, write) {
    const grant = await readJson(grantPath(owner));
    if (!grant || grant.revoked || !(write ? grant.write : grant.read)) {
      throw new Error("This project has no active permission for the operation on this device.");
    }
    const root = await workspaces.ensure(owner);
    if (root !== grant.root || await rootIdentity(root) !== grant.rootIdentity) {
      throw new Error("Workspace changed. Reauthorize the managed folder.");
    }
    return grant;
  }

  async function permissions(identity) {
    const owner = scope(identity);
    const grant = await readJson(grantPath(owner));
    if (!grant || grant.revoked) return { read: false, write: false };
    let root;
    try {
      root = await workspaces.ensure(owner);
      if (await rootIdentity(root) !== grant.rootIdentity) return { read: false, write: false };
    }
    catch { return { read: false, write: false }; }
    return { read: grant.root === root && grant.read, write: grant.root === root && grant.write };
  }

  async function reconcile(identity, entry) {
    const owner = scope(identity);
    if (entry.state !== "unknown" || typeof entry.id !== "string" || !KEY.test(entry.id)) return null;
    try {
      const grant = await authorize(owner, true);
      const file = path.join(journal, digest(JSON.stringify([owner, entry.id])) + ".json");
      const record = await readJson(file);
      if (record?.state !== "started" || !record.publication || record.workspace !== grant.root
        || record.taskId !== entry.taskId || record.generation !== entry.generation) return "manual";
      const relative = runtimePath(record.path, true);
      if (!await workspaces.recoverCreate(grant.root, relative, record.publication)) return "manual";
      // The backend outcome and local replay fence stay unknown.
      return "verified";
    } catch {
      return "manual";
    }
  }

  async function execute(identity, job, { confirmWrite } = {}) {
    const owner = scope(identity);
    if (JSON.stringify(owner) !== JSON.stringify(scope(job.scope))) {
      throw new Error("The operation does not belong to this runtime scope.");
    }
    if (typeof job.id !== "string" || !KEY.test(job.id) || typeof job.taskId !== "string"
      || !KEY.test(job.taskId) || !Number.isSafeInteger(job.generation) || job.generation < 1
      || !Number.isSafeInteger(job.expiresAt) || job.expiresAt <= now()
      || job.expiresAt > now() + MAX_AGE_MS) {
      throw new Error("Invalid or expired workspace operation.");
    }
    const command = commandFor(job);
    const write = WRITES.has(command.operation);
    await setUp();
    const grant = await authorize(owner, write);
    workspaces.target(grant.root, command.path);
    if (!write) return read(grant.root, command);

    const file = path.join(journal, digest(JSON.stringify([owner, job.id])) + ".json");
    const fingerprint = digest(JSON.stringify([job.taskId, job.generation, command]));
    function replay(record) {
      if (record.fingerprint !== fingerprint) throw new Error("Operation ID is already bound to a different request.");
      if (record.state === "started") return { state: "unknown", operationId: job.id };
      return record.result;
    }
    let prior;
    try {
      prior = await readJson(file);
    } catch (error) {
      // The exclusive intent record may have been interrupted before fsync.
      if (error instanceof SyntaxError) return { state: "unknown", operationId: job.id };
      throw error;
    }
    if (prior) return replay(prior);
    const directory = await fs.opendir(journal);
    let count = 0;
    for await (const _ of directory) {
      if (++count >= MAX_WRITES) throw new Error("Local operation journal capacity reached.");
    }
    const proposed = command.operation === "workspace.create"
      ? { proposed: command.text }
      : await read(grant.root, { ...command, operation: "workspace.diff" });
    if (!confirmWrite || !await confirmWrite({
      owner, taskId: job.taskId, operationId: job.id, path: command.path, ...proposed,
    })) return { state: "denied", operationId: job.id };
    const current = await authorize(owner, true);
    if (current.grantId !== grant.grantId || job.expiresAt <= now()) {
      throw new Error("Authorization changed before the write.");
    }

    const started = { state: "started", fingerprint, taskId: job.taskId, generation: job.generation };
    try {
      await persist(file, started, { exclusive: true });
    } catch (error) {
      if (error.code === "EEXIST") {
        const committed = await readJson(file).catch(() => null);
        return committed ? replay(committed) : { state: "unknown", operationId: job.id };
      }
      throw error;
    }
    try {
      let snapshot;
      if (command.operation === "workspace.create") {
        await workspaces.create(grant.root, command.path.slice(0, -1), command.path.at(-1),
          false, command.text, publication => persist(file, {
            ...started, publication, path: command.path, workspace: grant.root,
          }));
        snapshot = await workspaces.snapshot(grant.root, command.path);
      } else {
        snapshot = await workspaces.applyText(grant.root, command.path, command.text, command.revision);
      }
      const result = { state: "completed", operationId: job.id, taskId: job.taskId,
        generation: job.generation, path: command.path, revision: snapshot.revision,
        bytes: Buffer.byteLength(snapshot.text) };
      await persist(file, { ...started, state: "completed", result });
      return result;
    } catch (error) {
      const conflicts = error.code === "EEXIST" || /^The file changed\./.test(error.message);
      if (!conflicts) return { state: "unknown", operationId: job.id };
      const result = { state: "conflict", operationId: job.id };
      await persist(file, { ...started, state: "conflict", result });
      return result;
    }
  }

  async function read(root, command) {
    if (command.operation === "workspace.list" || command.operation === "workspace.search") {
      const { entries, truncated } = await workspaces.list(root, command.path);
      const allowed = entries.filter(entry => !entry.name.startsWith(".")
        && (entry.directory || SAFE_FILE.test(entry.name))
        && (command.path.length || SECTION.has(entry.name)));
      const matching = command.operation === "workspace.search"
        ? allowed.filter(item => item.name.toLowerCase().includes(command.query.toLowerCase())) : allowed;
      return { entries: matching.slice(0, 50), truncated: truncated || matching.length > 50 };
    }
    const snapshot = await workspaces.snapshot(root, command.path);
    if (Buffer.byteLength(snapshot.text) > MAX_TEXT) throw new Error("Workspace result exceeds the read limit.");
    if (command.operation === "workspace.diff") {
      return { revision: snapshot.revision, current: snapshot.text, proposed: command.text };
    }
    return snapshot;
  }

  async function attachment(identity, parts, revision) {
    const owner = scope(identity);
    const command = commandFor({ operation: "workspace.read", path: parts });
    if (!/\.(txt|md|csv|json)$/i.test(parts.at(-1))) throw new Error("Choose a supported file.");
    const grant = await authorize(owner, false);
    const result = await read(grant.root, command);
    if (result.revision !== revision) throw new Error("File changed. Preview it again.");
    if (!result.text || result.text.length > 6000) throw new Error("Choose a file with 1–6000 characters.");
    await authorize(owner, false);
    return result;
  }

  return { setGrant, permissions, execute, reconcile, attachment };
}

module.exports = { createLocalRuntime };
