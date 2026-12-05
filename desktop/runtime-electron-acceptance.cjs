// Test-only: connect the native workspace panel to the isolated HTTPS acceptance API.
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { _electron } = require("../frontend/node_modules/playwright");
const { expect } = require("../frontend/node_modules/@playwright/test");

async function run() {
  const [mode, origin, fingerprint, profile, workspace, business, project] = process.argv.slice(2);
  const app = await _electron.launch({
    executablePath: process.env.FLUXUS_ELECTRON_BINARY,
    args: [__dirname, "--user-data-dir=" + profile, "--ignore-certificate-errors-spki-list=" + fingerprint],
    env: { ...process.env, FLUXUS_DESKTOP_ORIGIN: origin },
  });
  let interrupted = false;
  try {
    const main = await app.firstWindow();
    await main.waitForLoadState("domcontentloaded");
    assert.equal(new URL(main.url()).origin, origin);
    assert.equal(await main.evaluate(() => typeof window.workspace), "undefined");
    await app.evaluate(async ({ session, dialog, shell }, config) => {
      const target = session.fromPartition("persist:fluxus-desktop");
      for (const { name, value } of config.cookies) {
        await target.cookies.set({ url: config.origin, name, value, httpOnly: true, secure: true });
      }
      shell.openPath = async folder => {
        if (folder !== config.workspace) return "Unexpected folder";
        return "";
      };
      const expected = {
        "outputs/analysis.md": "# Analysis\nCohort B: 27 responses.\n",
        "outputs/strategy.md": "# Strategy\nUse cohort B as the baseline.\n",
        "reports/review.md": "# Review\nBoth artifacts agree on the cohort B baseline.\n",
      };
      dialog.showMessageBox = async (_window, options) => {
        const match = /^Allow the agent to write (.*)\?$/.exec(options.message);
        if (!match || expected[match[1]] !== options.detail) throw new Error("Unexpected approval content");
        return { response: 1 };
      };
    }, { origin, workspace, cookies: JSON.parse(process.env.FLUXUS_ACCEPTANCE_COOKIES) });
    const created = app.waitForEvent("window");
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items[1].click());
    const panel = await created;
    await panel.getByLabel("Business").selectOption(business);
    await panel.getByRole("combobox", { name: "Project", exact: true }).selectOption(project);
    const history = panel.getByRole("list", { name: "Recent workspace operations" });
    if (mode === "execute") {
      await panel.getByRole("button", { name: "Register this desktop" }).click();
      await expect(panel.locator("#runtimeStatus")).toContainText("Registered device");
      await expect(panel.getByRole("button", { name: "Connect project folder" })).toHaveCount(0);
      await expect(panel.getByText(/External folder connections are disabled/)).toBeVisible();
      await expect(panel.locator("#feedback")).toBeEmpty();
      await expect(panel.locator("#workspaceRoot")).toHaveText(workspace);
      await expect(panel.locator("#businessRoot")).toHaveText(path.dirname(path.dirname(workspace)));
      await panel.getByRole("button", { name: "Open project folder in Explorer" }).click();
      await expect(panel.getByRole("combobox", { name: "Project", exact: true })).toBeEnabled();
      await expect(panel.locator("#feedback")).toBeEmpty();
      await fs.writeFile(path.join(workspace, "inputs", "market-data.csv"), "cohort,responses\nB,27\n");
      await panel.getByLabel("Allow reading this project folder").check();
      await panel.getByLabel("Allow proposing writes that require confirmation").check();
      await panel.getByRole("button", { name: "Save permissions" }).click();
      await expect(panel.locator("#feedback")).toContainText("Saved");
      await expect(panel.locator("#savedPermissions")).toContainText("Read allowed · Confirmed writes allowed");
      await panel.getByRole("button", { name: "Start project runtime" }).click();
      console.log("runtime ready");
      await expect(history.getByRole("listitem").filter({ hasText: "succeeded" })).toHaveCount(6, { timeout: 35000 });
      if (process.env.FLUXUS_TEST_KILL_AFTER_ACK === "1") {
        // Playwright may expose a launcher process on Windows. Terminate the actual main process.
        const mainPid = await app.evaluate(() => process.pid);
        const exited = once(app.process(), "exit");
        assert.equal(process.kill(mainPid, "SIGKILL"), true);
        interrupted = true;
        await exited;
        console.log("test Electron terminated after six acknowledged operations");
      } else await panel.getByRole("button", { name: "Stop project runtime" }).click();
    } else {
      await expect(panel.locator("#runtimeStatus")).toContainText("Registered device");
      await expect(panel.locator("#workspaceRoot")).toHaveText(workspace);
      await expect(history.getByRole("listitem").filter({ hasText: "succeeded" })).toHaveCount(6);
      await panel.getByRole("button", { name: "reports/" }).click();
      await panel.getByRole("button", { name: /review\.md/ }).click();
      await expect(panel.locator("#previewText")).toHaveText("# Review\nBoth artifacts agree on the cohort B baseline.\n");
      if (process.env.FLUXUS_RUNTIME_SCREENSHOT) {
        await panel.screenshot({ path: process.env.FLUXUS_RUNTIME_SCREENSHOT });
      }
      await panel.getByRole("button", { name: "Revoke project access" }).click();
      await expect(panel.locator("#feedback")).toHaveText("Project access revoked.");
      await expect(panel.locator("#savedPermissions")).toContainText("Read off · Confirmed writes off");
      assert.match(await fs.readFile(path.join(workspace, "reports", "review.md"), "utf8"), /Both artifacts agree/);
    }
  } finally {
    if (!interrupted) await app.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
