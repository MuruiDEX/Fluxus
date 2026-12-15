const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createHash } = require("node:crypto");
const { createWorkspaces, isWindowsUserProfile } = require("./workspaces.cjs");

const identity = { origin: "https://fixture.example", user: "owner", business: "one", project: "first" };

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "fluxus-workspace-test-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const profile = await fs.mkdir(path.join(base, "profile")).then(() => path.join(base, "profile"));
  return { base, profile, service: createWorkspaces(profile) };
}

test("preserve legacy folder contents and isolate managed business, account and project roots", async t => {
  const { base, profile, service } = await fixture(t);
  const selected = path.join(base, "existing");
  await fs.mkdir(selected);
  await fs.writeFile(path.join(selected, "keep.txt"), "leave this in place");
  const key = (...values) => createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
  const business = key(identity.origin, identity.user, identity.business);
  const project = key(business, identity.project);
  const mappings = JSON.stringify({ [business]: selected, [project]: selected });
  const mappingFile = path.join(profile, "workspace-mappings.json");
  await fs.writeFile(mappingFile, mappings);
  await assert.rejects(service.connect(identity, selected, "business"), /External folders are disabled/);
  const first = await service.ensure(identity);
  const second = await service.ensure({ ...identity, project: "second" });
  const other = await service.ensure({ ...identity, business: "another" });
  const account = await service.ensure({ ...identity, user: "other" });
  assert.ok(first.startsWith(profile + path.sep));
  assert.deepEqual(await fs.readdir(selected), ["keep.txt"]);
  assert.notEqual(first, second);
  assert.ok(other.startsWith(profile + path.sep) && account.startsWith(profile + path.sep));
  assert.notEqual(other, account);
  assert.equal(await createWorkspaces(profile).ensure(identity), first);
  assert.equal(await fs.readFile(path.join(selected, "keep.txt"), "utf8"), "leave this in place");
  await assert.rejects(service.connect({ ...identity, project: "second" }, first, "project"), /External folders are disabled/);
  assert.equal(await fs.readFile(mappingFile, "utf8"), mappings);
});

test("only accepts a profile below the configured local user-data folders", () => {
  const root = path.join(os.tmpdir(), "AppData");
  assert.equal(isWindowsUserProfile(path.join(root, "Fluxus"), [root]), true);
  assert.equal(isWindowsUserProfile(root, [root]), false);
  assert.equal(isWindowsUserProfile(root + "-shared", [root]), false);
  assert.equal(isWindowsUserProfile(path.join(root, "..", "shared"), [root]), false);
});

test("locates an existing managed project after restart without creating or adopting folders", async t => {
  const { profile, service } = await fixture(t);
  assert.equal(await service.locate(identity), null);
  assert.deepEqual(await fs.readdir(profile), []);
  const managed = await service.ensure(identity);
  assert.equal(await createWorkspaces(profile).locate(identity), managed);
  assert.equal(await service.locate({ ...identity, project: "different" }), null);
  assert.equal(await service.locate({ ...identity, user: "different" }), null);
});

test("creates without overwriting, lists, previews and renames actual text files", async t => {
  const { profile, service } = await fixture(t);
  const root = await service.ensure(identity);
  await service.create(root, ["outputs"], "finding.txt", false, "positive margin");
  await service.create(root, ["outputs"], "kept.txt", false, "original");
  await assert.rejects(service.create(root, ["outputs"], "kept.txt", false), { code: "EEXIST" });
  await assert.rejects(service.renameFile(root, ["outputs", "finding.txt"], "kept.txt"), { code: "EEXIST" });
  await service.renameFile(root, ["outputs", "finding.txt"], "report.txt");
  assert.equal(await createWorkspaces(profile).preview(root, ["outputs", "report.txt"]), "positive margin");
  assert.equal(await service.preview(root, ["outputs", "kept.txt"]), "original");
  assert.equal((await service.usage(root)).bytes, Buffer.byteLength("positive marginoriginal"));
});

test("blocks traversal and local links in reads and writes", async t => {
  const { base, service } = await fixture(t);
  const root = await service.ensure(identity);
  const outside = path.join(base, "outside");
  await fs.mkdir(outside);
  const privateFile = path.join(outside, "private.txt");
  await fs.writeFile(privateFile, "outside content");
  await fs.symlink(outside, path.join(root, "junction"), process.platform === "win32" ? "junction" : "dir");
  await fs.link(privateFile, path.join(root, "hardlink.txt"));
  await assert.rejects(service.connect(identity, path.join(root, "junction"), "project"));
  await assert.rejects(service.preview(root, ["junction", "private.txt"]));
  await assert.rejects(service.preview(root, ["hardlink.txt"]));
  await assert.rejects(service.create(root, ["junction"], "inside.txt", false));
  for (const value of ["..", "CON.txt", "NUL .txt", "test.txt:stream", "other/file", "repeat."]) {
    await assert.rejects(service.create(root, [], value, false));
  }
  assert.deepEqual(await fs.readdir(outside), ["private.txt"]);
});

test("refuses creating inside a workspace above the storage budget", async t => {
  const { service } = await fixture(t);
  const root = await service.ensure(identity);
  const large = path.join(root, "inputs", "large.bin");
  await fs.writeFile(large, "");
  await fs.truncate(large, 100 * 1024 * 1024);
  await assert.rejects(service.create(root, [], "next.txt", false), /storage limit/);
});

test("rejects a stale revision and preserves the newer artifact", async t => {
  const { service, profile } = await fixture(t);
  const root = await service.ensure(identity);
  const file = ["outputs", "analysis.txt"];
  await service.create(root, ["outputs"], "analysis.txt", false, "first draft");
  const original = await service.snapshot(root, file);
  const updated = await service.applyText(root, file, "new result", original.revision);
  assert.notEqual(updated.revision, original.revision);
  await assert.rejects(service.applyText(root, file, "stale edit", original.revision), /file changed/);
  assert.deepEqual(await createWorkspaces(profile).snapshot(root, file), updated);
  assert.deepEqual(await fs.readdir(path.join(root, "outputs")), ["analysis.txt"]);
});

test("two concurrent edits based on one revision yield one winner", async t => {
  const { service } = await fixture(t);
  const root = await service.ensure(identity);
  const file = ["outputs", "draft.md"];
  await service.create(root, ["outputs"], "draft.md", false, "original");
  const { revision } = await service.snapshot(root, file);
  const changes = await Promise.allSettled(["A", "B"].map(text => service.applyText(root, file, text, revision)));
  const completed = changes.filter(change => change.status === "fulfilled");
  assert.equal(completed.length, 1);
  assert.deepEqual(await service.snapshot(root, file), completed[0].value);
});
