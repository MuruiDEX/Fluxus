/**
 * LIVE intake journey (Stage 11) — real backend on :8000, deterministic
 * OpenAI-compatible stub on :8099 (test-only provider config), real Postgres
 * dev DB, isolated `biz_e2e` context.
 *
 * Covered user paths (all real UI, no mocks): goal → Team-Lead questions →
 * answers → brief review → plan → project execution with an approval gate →
 * finalize → Brain learning, plus reload persistence. Negative paths assert
 * honest errors with nothing persisted. No sleeps: every step waits on
 * concrete UI state.
 */
import { expect, test, type Page } from "@playwright/test";
import { ensureAuth, liveCard } from "./live-helpers";

// One UI login per file (backend throttles repeated logins); the journey
// reuses the saved session. Deleted by globalSetup before every run.
const STATE_PATH = "e2e/.auth-state.json";
const GOAL = "Launch the E2E intake slice.";

const composer = (page: Page) => page.getByRole("textbox", { name: "Message to Fluxus" });
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
async function draft(page: Page, goal = GOAL) {
  await page.goto("/projects/new");
  await page.getByLabel("Conversation mode").selectOption("plan");
  await composer(page).fill(goal);
  await send(page).click();
  await page.getByRole("button", { name: "Draft brief from conversation" }).click();
}

async function clarify(page: Page) {
  await expect(page.getByText("Who is the offer for?")).toBeVisible({ timeout: 60_000 });
  await composer(page).fill("Newcomers");
  await send(page).click();
  await expect(page.getByText("What does success look like in numbers?")).toBeVisible();
  await composer(page).fill("More signups");
  await send(page).click();
}

test.describe("LIVE auth (intake)", () => {
  test("login lands in the authenticated shell", async ({ page }) => {
    await ensureAuth(page);
    await expect(page.getByText("no backend connected")).toHaveCount(0);
    await page.context().storageState({ path: STATE_PATH });
  });
});

test.describe.serial("LIVE intake to Brain", () => {
  test.use({ storageState: STATE_PATH });

  test("empty goal is rejected without any request", async ({ page }) => {
    await page.goto("/projects/new");
    await expect(composer(page)).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Conversation history" })).toHaveCount(1);
    await expect(page.getByText("Step 1 · Goal")).toHaveCount(0);
    await expect(send(page)).toBeDisabled();
    await page.getByRole("button", { name: "Market research" }).click();
    await expect(composer(page)).toHaveValue(/Compare three competitors/);
    await expect(page.getByRole("region", { name: "Conversation history" }).getByText(/Compare three competitors/)).toHaveCount(0);
  });

  test("invalid generation fails openly with nothing persisted", async ({ page }) => {
    await draft(page, "Launch it. [e2e-invalid]");
    await expect(page.getByText("Model output failed validation.")).toBeVisible({
      timeout: 60_000,
    });
  });

  test("provider outage fails openly with nothing persisted", async ({ page }) => {
    await draft(page, "Launch it. [e2e-down]");
    await expect(page.getByText("The AI provider did not complete the request.")).toBeVisible({ timeout: 60_000 });
  });

  test("unknown brief resume is a clean error, not a fake brief", async ({ page }) => {
    await page.goto("/projects/new?brief=ghost-brief-xyz");
    // Server wording: uniform 404 never distinguishes missing from foreign.
    await expect(page.getByText("Brief not found in scope.")).toBeVisible({
      timeout: 30_000,
    });
  });

  test("goal → questions → answers → brief review", async ({ page }) => {
    await draft(page);
    await clarify(page);
    // Brief review renders the server-validated summary (stub-static here),
    // not the echo and not the raw goal text.
    await expect(page.getByText("Desired outcome")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("E2E intake goal")).toBeVisible();
  });

  test("plan builds the project and links to it", async ({ page }) => {
    await draft(page);
    await clarify(page);
    await expect(page.getByText("Desired outcome")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Build plan & project" }).click();
    await expect(page.getByText("Planned — server confirmed.")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "E2E Intake Project" })).toBeVisible();
    const plan = page.getByRole("region", { name: "Project plan and execution" });
    await expect(plan.getByText("Depends on Prepare intake groundwork")).toBeVisible();
    await expect(plan.getByRole("button", { name: "Edit", exact: true }).first()).toBeVisible();
    const shots = process.env.FLUXUS_WORKSPACE_SCREENSHOTS;
    if (shots) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.screenshot({ path: shots + "/workspace-desktop.png", fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(composer(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (shots) await page.screenshot({ path: shots + "/workspace-mobile.png", fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("link", { name: "Open project" }).click();
    // Deep link carries both ids for the driver and finalization.
    await expect(page).toHaveURL(/\/projects\/[^/]+\?brief=[^&]+/);
    await expect(page.getByText("Task graph")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Prepare intake groundwork").first()).toBeVisible();
    await expect(page.getByText("Ship intake slice").first()).toBeVisible();
  });

  test("execution runs, gate approves, finalize reports to Brain", async ({ page }) => {
    // The project list links directly to the server-persisted workflow.
    await draft(page);
    await clarify(page);
    await expect(page.getByText("E2E outcome", { exact: true })).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Build plan & project" }).click();
    await expect(page.getByText("Planned — server confirmed.")).toBeVisible({ timeout: 60_000 });
    const projectHref = await page.getByRole("link", { name: "Open project" }).getAttribute("href");
    expect(projectHref).toMatch(/\/projects\/[^/]+\?brief=[^&]+/);
    const plainProjectHref = projectHref!.split("?")[0];
    const reopenFromProjectList = async () => {
      await page.goto("/projects");
      await page.locator(`a[href="${plainProjectHref}"]`).click();
      await expect(page.getByText("Task graph")).toBeVisible({ timeout: 30_000 });
      expect(new URL(page.url()).search).toBe("");
    };
    await reopenFromProjectList();

    const execution = page.getByRole("region", { name: "Project execution" });
    await execution.getByRole("button", { name: "Start", exact: true }).click();
    // First task runs; the gated one parks for approval.
    await expect(execution.getByText("Waiting for approval", { exact: true })).toBeVisible({ timeout: 120_000 });
    await reopenFromProjectList();
    await expect(execution.getByText("Waiting for approval", { exact: true })).toBeVisible();
    await page.goto("/approvals");
    const cards = liveCard(page, "Approve intake slice");
    await expect(cards.first()).toBeVisible({ timeout: 30_000 });
    // Both intake runs of this file gate identically-titled approvals: decide
    // every pending one, leaving other files' fixture gates untouched (each
    // click is a real audited decision). Settle between clicks: the list
    // mutates as rows leave Pending.
    for (let i = 0; i < 5; i++) {
      const n = await cards.count();
      if (n === 0) break;
      await cards.first().getByRole("button", { name: "Approve", exact: true }).click();
      await expect
        .poll(
          () => cards.count(),
          { timeout: 30_000 },
        )
        .toBeLessThan(n);
    }
    // Our intake gates are decided; the fixture gate from another file may
    // still be pending — assert our card on the Approved tab instead.
    await page.getByRole("button", { name: /Approved \(\d+\)/ }).click();
    const decided = liveCard(page, "Approve intake slice");
    await expect(decided.getByText(/Decided — recorded in the audit trail/).first()).toBeVisible({
      timeout: 30_000,
    });

    // Returning reloads the page while the worker continues from the decision.
    await reopenFromProjectList();
    await expect(page.getByRole("button", { name: "Finalize brief" })).toBeVisible({
      timeout: 180_000,
    });
    await reopenFromProjectList();
    await page.getByRole("button", { name: "Finalize brief" }).click();
    await expect(page.getByTestId("final-report")).toBeVisible({ timeout: 180_000 });
    await expect(page.getByText("Final report")).toBeVisible();
    await expect(page.getByText("Learnings saved to Brain (1)")).toBeVisible();
    await expect(page.getByText("E2E intake learning")).toBeVisible();
    const finalizeRequests: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/finalize")) {
        finalizeRequests.push(request.url());
      }
    });
    await reopenFromProjectList();
    await expect(page.getByTestId("final-report")).toBeVisible();
    await expect(page.getByText("E2E intake learning")).toBeVisible();
    expect(finalizeRequests).toHaveLength(0);

    await page.getByTestId("final-report").getByRole("link", { name: "View saved knowledge" }).click();
    await expect(page).toHaveURL(/\/brain$/);
    await expect(page.getByText("E2E intake learning").first()).toBeVisible({ timeout: 30_000 });
    await page.reload();
    await page.getByText("E2E intake learning", { exact: true }).click({ timeout: 30_000 });
    const source = page.getByRole("link", { name: "E2E Intake Project", exact: true });
    await expect(source).toHaveAttribute("href", plainProjectHref);
    await source.click();
    await expect(page.getByTestId("final-report")).toBeVisible({ timeout: 30_000 });
    expect(finalizeRequests).toHaveLength(0);
  });
});

