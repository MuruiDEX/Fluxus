import { expect, test } from "@playwright/test";

test("Ask Fluxus preserves a failed goal and submits once per explicit attempt", async ({ page }) => {
  // Exercise the LIVE bundle and its actual stores without a paid provider call.
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/me")) {
      return route.fulfill({ json: {
        user: { id: "owner", email: "owner@example.test", displayName: "Owner" },
        businesses: ["studio"], csrf_token: "test-token",
      } });
    }
    if (path.endsWith("/businesses/studio")) {
      return route.fulfill({ json: {
        id: "studio", name: "Studio", ownerName: "Owner", metrics: {}, revenueSeries: [], healthBreakdown: [],
      } });
    }
    return route.fulfill({ json: { items: [], limit: 100, offset: 0, total: 0, contract: "1" } });
  });
  await page.goto("/");
  await expect(page.getByText("No hired agents")).toBeVisible();
  const goal = page.getByRole("textbox", { name: "Ask Fluxus" });
  const submit = page.getByRole("button", { name: "Send goal to Team Lead" });
  let attempts = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/businesses/*/briefs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    attempts += 1;
    const { goal } = route.request().postDataJSON();
    if (attempts === 1) {
      await pending;
      return route.fulfill({ status: 422, json: { error: { code: "validation_error", message: "Please narrow the goal." } } });
    }
    const businessId = route.request().url().split("/").at(-2);
    await route.fulfill({ json: {
      id: "dashboard-brief", businessId, goal, status: "questions_ready",
      questions: [{ id: "q1", text: "Which audience should we prioritize?" }],
      answers: [], summary: null, projectId: null, contract: "1",
    } });
  });
  await goal.fill("Plan a spring launch.");
  await goal.press("Control+Enter");
  await expect(submit).toBeDisabled();
  await goal.press("Control+Enter");
  await expect.poll(() => attempts).toBe(1);
  release();
  await expect(page.getByRole("alert").filter({ hasText: "Please narrow" })).toBeVisible();
  await expect(goal).toHaveValue("Plan a spring launch.");
  await submit.click();
  await expect(page.getByText("Which audience should we prioritize?")).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue brief" })).toHaveAttribute("href", "/projects/new?brief=dashboard-brief");
  await goal.press("Control+Enter");
  expect(attempts).toBe(2);
});
