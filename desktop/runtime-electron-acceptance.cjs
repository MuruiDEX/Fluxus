// Test-only: connect the native workspace panel to the isolated HTTPS acceptance API.
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { _electron } = require("../frontend/node_modules/playwright");
const { expect } = require("../frontend/node_modules/@playwright/test");

async function run() {
  const [mode, origin, fingerprint, profile, workspace, business, project] = process.argv.slice(2);
  const selectedInput = path.join(path.dirname(profile), "market-data.csv");
  if (mode === "execute") await fs.writeFile(selectedInput, "cohort,responses\nB,27\n");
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
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [config.selectedInput] });
      const expected = {
        "outputs/analysis.md": "# Analysis\nCohort B: 27 responses.\n",
        "outputs/strategy.md": "# Strategy\nUse cohort B as the baseline.\n",
        "reports/review.md": "# Review\nBoth artifacts agree on the cohort B baseline.\n",
        "reports/follow-up.md": "# Follow-up\nCompare the next cohort against the reviewed 27-response baseline.\n",
      };
      dialog.showMessageBox = async (_window, options) => {
        const match = /^Allow the agent to write (.*)\?$/.exec(options.message);
        if (!match || expected[match[1]] !== options.detail) throw new Error("Unexpected approval content");
        return { response: 1 };
      };
    }, { origin, workspace, selectedInput, cookies: JSON.parse(process.env.FLUXUS_ACCEPTANCE_COOKIES) });
    if (mode === "architect") {
      const page = await main.goto(`${origin}/settings`);
      try {
        await main.getByRole("button", { name: "Create a business" }).click({ timeout: 12000 });
      } catch (error) {
        console.error("Architect page", page?.status(), new URL(main.url()).pathname,
          (await main.locator("body").innerText()).slice(0, 600));
        throw error;
      }
      const architect = main.getByRole("region", { name: "Business Architect" });
      await expect(architect.getByRole("heading", { name: "Business Architect" })).toHaveCSS("display", "flex");
      await architect.getByRole("textbox", { name: "Message to Fluxus" })
        .fill("We need a research studio to compare customer signup cohorts.");
      await architect.getByText(/^Context ·/).click();
      await architect.getByRole("textbox", { name: "Business type" }).fill("Research service");
      await architect.getByRole("textbox", { name: "Industry", exact: true }).fill("Research");
      await architect.getByRole("button", { name: "Send", exact: true }).click();
      await expect(main.getByText("Proposed business · Growth Research")).toBeVisible();
      if (process.env.FLUXUS_RUNTIME_SCREENSHOT) {
        await main.getByText("Proposed business · Growth Research").scrollIntoViewIfNeeded();
        await main.screenshot({ path: path.join(path.dirname(process.env.FLUXUS_RUNTIME_SCREENSHOT), "architect.png") });
      }
      await main.getByRole("button", { name: "Edit proposal" }).click();
      await main.getByRole("textbox", { name: "Business name" }).fill("Customer Cohort Studio");
      await main.getByText("Add optional business context").click();
      await main.getByRole("textbox", { name: "Business description" })
        .fill("Compare signup cohorts with the provided response dataset. Use synthetic data only.");
      await main.getByRole("button", { name: "Review business" }).click();
      await main.getByRole("button", { name: "Create business", exact: true }).click();
      await expect(main.getByText("Business created and selected.")).toBeVisible();
      return;
    }
    if (mode === "browser" || mode === "plan") {
      const page = await main.goto(`${origin}/projects/${project}`);
      try {
        await main.getByLabel("Select business").selectOption(business, { timeout: 12000 });
      } catch (error) {
        console.error("Project page", page?.status(), new URL(main.url()).pathname,
          (await main.locator("body").innerText()).slice(0, 600));
        throw error;
      }
      await main.getByRole("link", { name: "Continue in Ask Fluxus" }).click();
      await expect(main.getByRole("region", { name: "Ask Fluxus" })).toBeVisible();
      await expect(main.getByRole("heading", { name: "Ask Fluxus" })).toHaveCSS("display", "flex");
      if (mode === "plan") {
        await main.getByLabel("Conversation mode").selectOption("plan");
        await main.getByRole("textbox", { name: "Message to Fluxus" })
          .fill("Use the existing cohort review to recommend a follow-up comparison.");
        await main.getByRole("button", { name: "Send", exact: true }).click();
        await main.getByRole("button", { name: "Draft brief from conversation" }).click();
        await expect(main.getByText("Who is the audience?")).toBeVisible();
        await main.getByRole("textbox", { name: "Message to Fluxus" }).fill("Solo founders");
        await main.getByRole("button", { name: "Send", exact: true }).click();
        await expect(main.getByText("What is the budget?")).toBeVisible();
        await main.getByRole("textbox", { name: "Message to Fluxus" }).fill("Five thousand");
        await main.getByRole("button", { name: "Send", exact: true }).click();
        await main.getByRole("button", { name: "Build next plan" }).click();
        await expect(main.getByText("Planned — server confirmed.")).toBeVisible();
        return;
      }
      await expect(main.getByRole("region", { name: "Conversation history" })
        .getByText("Use the existing cohort review to recommend a follow-up comparison.")).toBeVisible();
      await main.getByText(/^Context ·/).click();
      await main.getByRole("textbox", { name: /Managed file references/ }).fill("reports/review.md");
      await main.getByRole("textbox", { name: "Message to Fluxus" }).fill("What did the second cycle produce?");
      await main.getByRole("button", { name: "Send", exact: true }).click();
      await expect(main.getByText("The saved follow-up compares the next cohort with the baseline.")).toBeVisible();
      if (process.env.FLUXUS_RUNTIME_SCREENSHOT) {
        const destination = path.dirname(process.env.FLUXUS_RUNTIME_SCREENSHOT);
        for (const width of [1440, 390]) {
          await main.setViewportSize({ width, height: width === 1440 ? 1000 : 850 });
          await expect(main.getByRole("textbox", { name: "Message to Fluxus" })).toBeVisible();
          assert.equal(await main.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await main.screenshot({ path: path.join(destination, `conversation-${width}.png`), fullPage: true });
        }
      }
      return;
    }
    const created = app.waitForEvent("window");
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items[1].click());
    const panel = await created;
    await panel.getByLabel("Business").selectOption(business);
    await panel.getByRole("combobox", { name: "Project", exact: true }).selectOption(project);
    if (await panel.getByRole("button", { name: "Create managed folder" }).isVisible()) {
      await panel.getByRole("button", { name: "Create managed folder" }).click();
    }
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
      await panel.getByRole("button", { name: "Import a text input…" }).click();
      await expect(panel.locator("#feedback")).toContainText("Added locally as inputs/market-data.csv");
      await expect(panel.getByRole("button", { name: /market-data\.csv/ })).toBeVisible();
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
    } else if (mode === "continue") {
      await expect(panel.locator("#workspaceRoot")).toHaveText(workspace);
      await expect(panel.locator("#savedPermissions")).toContainText("Read allowed · Confirmed writes allowed");
      await panel.getByRole("button", { name: "Start project runtime" }).click();
      console.log("runtime ready");
      await expect(history.getByRole("listitem").filter({ hasText: "succeeded" })).toHaveCount(8, { timeout: 35000 });
      await panel.getByRole("button", { name: "Stop project runtime" }).click();
    } else {
      await expect(panel.locator("#runtimeStatus")).toContainText("Registered device");
      await expect(panel.locator("#workspaceRoot")).toHaveText(workspace);
      await expect(history.getByRole("listitem").filter({ hasText: "succeeded" })).toHaveCount(8);
      await panel.getByRole("button", { name: "reports/" }).click();
      await panel.getByRole("button", { name: /review\.md/ }).click();
      await expect(panel.locator("#previewText")).toHaveText("# Review\nBoth artifacts agree on the cohort B baseline.\n");
      await panel.getByRole("button", { name: /follow-up\.md/ }).click();
      await expect(panel.locator("#previewText")).toContainText("reviewed 27-response baseline");
      if (process.env.FLUXUS_RUNTIME_SCREENSHOT) {
        await panel.screenshot({ path: process.env.FLUXUS_RUNTIME_SCREENSHOT, fullPage: true });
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
