const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { createLocalRuntime } = require("./local-runtime.cjs");
const { createWorkspaces } = require("./workspaces.cjs");

const identity = {
  origin: "https://fixture.example", user: "operator", business: "sample",
  project: "research", device: "test-desktop",
};
const clock = () => 1000;
const approve = { confirmWrite: async () => true };
const hash = value => createHash("sha256").update(value).digest("hex");
const job = (id, operation, filePath, extra) => ({
  id, operation, path: filePath, scope: identity, taskId: "task-a", generation: 1,
  expiresAt: 61_000, ...extra,
});

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "fluxus-runtime-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const profile = path.join(directory, "profile");
  await fs.mkdir(profile);
  const workspaces = createWorkspaces(profile);
  const workspace = await workspaces.ensure(identity);
  const runtime = createLocalRuntime(profile, workspaces, clock);
  return { profile, workspace, workspaces, runtime };
}

test("reads a CSV and persists two delivered artifacts exactly once across restart", async t => {
  const { profile, workspace, runtime } = await fixture(t);
  await runtime.setGrant(identity, { read: true, write: true });
  await fs.writeFile(path.join(workspace, "inputs", "cohort.csv"), "group,count\nB,27\n");
  const csv = await runtime.execute(identity, job("csv", "workspace.read", ["inputs", "cohort.csv"]));
  assert.equal(csv.text, "group,count\nB,27\n");
  const analysis = job("create-a", "workspace.create", ["outputs", "analysis.md"],
    { text: "# Analysis\nCohort B had 27 responses.\n" });
  const replies = await Promise.all([
    runtime.execute(identity, analysis, approve), runtime.execute(identity, analysis, approve),
  ]);
  assert.ok(replies.some(result => result.state === "completed"));
  const restarted = createLocalRuntime(profile, undefined, clock);
  const replay = await restarted.execute(identity, analysis);
  assert.equal(replay.state, "completed");
  assert.equal(replay.revision, hash(analysis.text));
  await assert.rejects(restarted.execute(identity, { ...analysis, text: "different" }, approve), /already bound/);
  const strategy = job("create-b", "workspace.create", ["outputs", "strategy.md"],
    { taskId: "task-b", text: "# Strategy\nUse cohort B as the baseline.\n" });
  assert.equal((await restarted.execute(identity, strategy, approve)).state, "completed");
  const read = await restarted.execute(identity, job("review", "workspace.search", ["outputs"],
    { taskId: "reviewer", query: ".md" }));
  assert.deepEqual(read.entries.map(row => row.name).sort(), ["analysis.md", "strategy.md"]);
  assert.equal(await fs.readFile(path.join(workspace, "outputs", "analysis.md"), "utf8"), analysis.text);
  assert.equal(await fs.readFile(path.join(workspace, "outputs", "strategy.md"), "utf8"), strategy.text);
  if (process.env.FLUXUS_RUNTIME_EVIDENCE_DIR) {
    const evidence = await fs.mkdtemp(path.join(process.env.FLUXUS_RUNTIME_EVIDENCE_DIR, "files-"));
    for (const name of ["analysis.md", "strategy.md"]) {
      await fs.copyFile(path.join(workspace, "outputs", name), path.join(evidence, name));
    }
    console.log("Runtime artifact evidence:", evidence);
  }
});

test("requires explicit scope and write confirmation and rejects stale revisions", async t => {
  const { workspace, runtime } = await fixture(t);
  const change = job("create", "workspace.create", ["outputs", "note.md"], { text: "original" });
  await assert.rejects(runtime.execute(identity, change, approve), /active permission/);
  await runtime.setGrant(identity, { read: true, write: false });
  await assert.rejects(runtime.execute(identity, change, approve), /active permission/);
  await runtime.setGrant(identity, { read: true, write: true });
  assert.equal((await runtime.execute(identity, change)).state, "denied");
  assert.equal((await runtime.execute(identity, change, approve)).state, "completed");
  const proposed = job("edit", "workspace.edit", change.path, { text: "revision", revision: hash("original") });
  const result = await runtime.execute(identity, proposed, {
    confirmWrite: async preview => {
      assert.equal(preview.current, "original");
      assert.equal(preview.proposed, "revision");
      await fs.writeFile(path.join(workspace, ...change.path), "human edit");
      return true;
    },
  });
  assert.equal(result.state, "conflict");
  assert.equal(await fs.readFile(path.join(workspace, ...change.path), "utf8"), "human edit");
  await assert.rejects(runtime.execute({ ...identity, device: "other" }, change, approve), /scope/);
  await assert.rejects(runtime.execute(identity, { ...change, expiresAt: clock() }, approve), /expired/);
  await assert.rejects(runtime.execute(identity, { ...change, path: ["outputs", "..", "unsafe.md"] }, approve));
  await assert.rejects(runtime.execute(identity, { ...change, path: ["outputs", "x:stream.md"] }, approve));
  await runtime.setGrant(identity, { read: false, write: false });
  await assert.rejects(runtime.execute(identity, change), /active permission/);
});

test("ambiguous writes stay unknown after restart and cannot be replayed", async t => {
  const { profile, workspace, workspaces } = await fixture(t);
  const runtime = createLocalRuntime(profile, {
    ...workspaces,
    async create(...args) {
      await workspaces.create(...args);
      throw new Error("Simulated disconnect after the local write");
    },
  }, clock);
  await runtime.setGrant(identity, { read: true, write: true });
  const operation = job("lost", "workspace.create", ["outputs", "recovery.md"], { text: "written" });
  assert.equal((await runtime.execute(identity, operation, approve)).state, "unknown");
  const restarted = createLocalRuntime(profile, undefined, clock);
  assert.equal((await restarted.execute(identity, operation, approve)).state, "unknown");
  assert.equal(await fs.readFile(path.join(workspace, ...operation.path), "utf8"), "written");
});

test("managed project identity changes invalidate an in-flight grant", async t => {
  const { workspace, workspaces, runtime } = await fixture(t);
  await runtime.setGrant(identity, { write: true });
  const moved = workspace + "-previous";
  const change = job("identity-changed", "workspace.create", ["outputs", "out.md"], { text: "new" });
  await assert.rejects(runtime.execute(identity, change, {
    confirmWrite: async () => {
      await fs.rename(workspace, moved);
      await workspaces.ensure(identity);
      return true;
    },
  }), /Reauthorize the managed folder/);
  for (const root of [workspace, moved]) {
    assert.deepEqual(await fs.readdir(path.join(root, "outputs")), []);
  }
  assert.deepEqual(await runtime.permissions(identity), { read: false, write: false });
});

test("conversation file retrieval is grant-bound, revision-bound and limited", async t => {
  const { workspace, runtime } = await fixture(t);
  const parts = ["outputs", "review.md"];
  const file = path.join(workspace, ...parts);
  await fs.writeFile(file, "# Review");
  await assert.rejects(runtime.attachment(identity, parts, hash("# Review")));
  await runtime.setGrant(identity, { read: true, write: false });
  const result = await runtime.attachment(identity, parts, hash("# Review"));
  assert.equal(result.text, "# Review");
  await assert.rejects(runtime.attachment(identity, ["..", "review.md"], hash("# Review")));
  await assert.rejects(runtime.attachment(identity, ["outputs", ".env"], hash("")));
  await assert.rejects(runtime.attachment({ ...identity, project: "other" }, parts, hash("# Review")));
  await fs.writeFile(file, "replaced");
  await assert.rejects(runtime.attachment(identity, parts, hash("# Review")));
  const oversized = "x".repeat(6001);
  await fs.writeFile(file, oversized);
  await assert.rejects(runtime.attachment(identity, parts, hash(oversized)));
  await runtime.setGrant(identity, { read: false, write: false });
  await assert.rejects(runtime.attachment(identity, parts, hash(oversized)));
});
