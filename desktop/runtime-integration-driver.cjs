// Test driver for the same filesystem runtime used by the Electron main process.
const { createLocalRuntime } = require("./local-runtime.cjs");
const { createWorkspaces } = require("./workspaces.cjs");

async function run() {
  const [profile, mode, input] = process.argv.slice(2);
  const { identity, job } = JSON.parse(input);
  const workspaces = createWorkspaces(profile);
  const runtime = createLocalRuntime(profile, workspaces);
  if (mode === "root") return { root: await workspaces.ensure(identity) };
  if (mode === "bind") {
    const root = await workspaces.ensure(identity);
    await runtime.setGrant(identity, { read: true, write: true });
    return { root };
  }
  return runtime.execute(identity, { ...job.arguments, ...job, scope: identity },
    { confirmWrite: async () => true });
}
run().then(result => process.stdout.write(JSON.stringify(result))).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
