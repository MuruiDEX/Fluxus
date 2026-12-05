const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createLocalRuntime } = require("./local-runtime.cjs");
const { createWorkspaces } = require("./workspaces.cjs");

const identity = { origin: "https://example.test", user: "fixture", business: "test",
  project: "test", device: "fixture" };
const job = { operation: "workspace.create", scope: identity, taskId: "task", generation: 1,
  id: "create", expiresAt: 60_000, path: ["outputs", "result.md"], text: "confirmed result" };

async function child(profile, phase, operation) {
  async function stopHere() {
    process.send("checkpoint");
    await new Promise(() => {});
  }
  // Keep the child alive at the barrier until the parent terminates it.
  process.on("message", () => {});
  const workspace = createWorkspaces(profile);
  if (phase === "intent") {
    const open = fs.open;
    fs.open = async (file, ...args) => {
      const handle = await open(file, ...args);
      if (path.dirname(file) === path.join(profile, "local-runtime", "operations")) {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async data => {
          await write(data.slice(0, 3));
          await stopHere();
        };
      }
      return handle;
    };
  }
  const method = operation.operation === "workspace.create" ? "create" : "applyText";
  const persistChange = workspace[method];
  if (phase === "linked") {
    const link = fs.link;
    fs.link = async (...args) => {
      await link(...args);
      await stopHere();
    };
  }
  workspace[method] = async (...args) => {
    const result = await persistChange(...args);
    if (phase === "published") await stopHere();
    return result;
  };
  const writeFile = fs.writeFile;
  fs.writeFile = async (file, data, options) => {
    if (phase === "writing" && typeof data === "string" && data === job.text) {
      await writeFile(file, data.slice(0, 3), options);
      await stopHere();
    }
    return writeFile(file, data, options);
  };
  const runtime = createLocalRuntime(profile, workspace, () => 1000);
  const result = await runtime.execute(identity, operation, { confirmWrite: async () => {
    if (phase === "before") await stopHere();
    return true;
  } });
  assert.equal(result.state, "completed");
  if (phase === "journalled") await stopHere();
}

if (process.argv[2] === "--child") {
  child(process.argv[3], process.argv[4], JSON.parse(process.argv[5])).catch(err => { console.error(err); process.exit(1); });
} else {
  const { test } = require("node:test");
  for (const operation of ["workspace.create", "workspace.edit"]) {
    const phases = ["before", "writing", "published", "journalled"];
    if (operation === "workspace.create") phases.push("intent", "linked", "linked-conflict");
    for (const phase of phases) {
      test(operation + " process termination at " + phase, { timeout: 20000 }, async t => {
        const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "fluxus-crash-"));
        t.after(() => fs.rm(dir, { recursive: true, force: true }));
        const profile = path.join(dir, "profile");
        await fs.mkdir(profile);
        const workspaces = createWorkspaces(profile);
        const folder = await workspaces.ensure(identity);
        await createLocalRuntime(profile).setGrant(identity, { write: true });
        const request = { ...job, operation };
        const file = path.join(folder, ...job.path);
        if (operation === "workspace.edit") {
          await fs.writeFile(file, "prior result");
          request.revision = (await workspaces.snapshot(folder, job.path)).revision;
        }
        const worker = fork(__filename, ["--child", profile,
          phase === "linked-conflict" ? "linked" : phase, JSON.stringify(request)], { execArgv: [] });
        t.after(() => worker.kill());
        const exit = once(worker, "exit");
        const checkpoint = await Promise.race([once(worker, "message"), exit]);
        assert.equal(checkpoint[0], "checkpoint");
        worker.kill("SIGKILL");
        await exit;
        if (["before", "intent", "writing"].includes(phase)) {
          if (operation === "workspace.edit") assert.equal(await fs.readFile(file, "utf8"), "prior result");
          else await assert.rejects(fs.readFile(file), { code: "ENOENT" });
        } else assert.equal(await fs.readFile(file, "utf8"), job.text);
        const restarted = createLocalRuntime(profile, undefined, () => 1000);
        const entry = { ...request, state: "unknown" };
        if (phase === "linked" || phase === "linked-conflict") {
          assert.equal((await fs.stat(file)).nlink, 2);
          await assert.rejects(workspaces.preview(folder, job.path), /Links and special files/);
          if (phase === "linked-conflict") {
            const temporary = (await fs.readdir(path.dirname(file))).find(name => name.endsWith(".tmp"));
            const other = path.join(path.dirname(file), temporary);
            await fs.unlink(other);
            await fs.writeFile(other, "unrelated file");
            assert.equal(await restarted.reconcile(identity, entry), "manual");
            assert.equal(await fs.readFile(other, "utf8"), "unrelated file");
          } else {
            assert.equal(await restarted.reconcile(identity, entry), "verified");
            assert.equal(await restarted.reconcile(identity, entry), "verified");
            assert.equal(await workspaces.preview(folder, job.path), job.text);
            assert.deepEqual(await fs.readdir(path.dirname(file)), ["result.md"]);
          }
        } else if (phase === "intent") {
          assert.equal(await restarted.reconcile(identity, entry), "manual");
        }
        const replay = await restarted.execute(identity, request, { confirmWrite: async () => phase === "before" });
        assert.equal(replay.state, ["before", "journalled"].includes(phase) ? "completed" : "unknown");
      });
    }
  }
}
