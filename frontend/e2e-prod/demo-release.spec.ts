import { expect, test, type Page } from "@playwright/test";

const goal = "Plan a launch campaign for Northstar Fitness in Krakow.";

async function askFluxus(page: Page) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Ask Fluxus" }).fill(goal);
  await page.getByRole("button", { name: "Send goal to Team Lead" }).click();
  await expect(page).toHaveURL(/\/projects\/new\?goal=/);
  await expect(page.getByText("TEAM LEAD", { exact: false }).first()).toBeVisible();
}

function watchBackend(page: Page) {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/v1/")) requests.push(request.url());
  });
  return requests;
}

test("Demo 0.1 desktop journey links a saved report to its source", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const requests = watchBackend(page);
  await page.clock.install();
  await askFluxus(page);
  await page.locator("main input").fill("Own products and small-group coaching");
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await page.getByRole("button", { name: /Skip — build the brief/ }).click();
  await expect(page.getByRole("heading", { name: "Business brief" })).toBeVisible();
  await page.getByRole("button", { name: /Build My AI Team & Launch/ }).click();
  await expect(page).toHaveURL(/\/projects\/proj_custom_/);
  const source = new URL(page.url()).pathname;
  await page.getByRole("link", { name: "View AI Office" }).click();
  const map = page.getByRole("region", { name: "Dependency map" });
  const node = (title: string) => map.locator(".office-map-node").filter({ hasText: title });
  await expect(node("Brand Identity")).toHaveAttribute("data-state", "waiting_dependency");
  await expect(node("Market Research")).toHaveAttribute("data-state", "running");
  await page.screenshot({ path: info.outputPath("desktop-workforce.png") });
  await page.clock.runFor(36_000);
  await expect(node("Market Research")).toHaveAttribute("data-state", "completed");
  await expect(node("Brand Identity")).toHaveAttribute("data-state", "running");
  await page.clock.runFor(34_000);
  await expect(node("Brand Identity")).toHaveAttribute("data-state", "completed");
  await page.goBack();
  const report = page.getByRole("heading", { name: "Final report · Demo" }).locator("..");
  await expect(report).toContainText("evening small-group");
  await report.getByRole("link", { name: "View saved knowledge" }).click();
  await expect(page).toHaveURL(/\/brain$/);
  await page.getByText(/^Final report — Plan a launch campaign/).click();
  const sourceLink = page.getByRole("link", { name: /^Plan a launch campaign/ });
  await expect(sourceLink).toHaveAttribute("href", source);
  await page.screenshot({ path: info.outputPath("desktop-brain.png") });
  await sourceLink.click();
  await expect(report).toBeVisible();
  await page.reload();
  await expect(page.getByText("Project not found", { exact: true })).toBeVisible();
  expect(requests).toEqual([]);
});

test("Demo 0.1 mobile intake and source project", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests = watchBackend(page);
  await askFluxus(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.goto("/brain");
  await page.getByText("Competitor findings", { exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: info.outputPath("mobile-brain.png") });
  await page.getByRole("link", { name: "Launch Kraków Fitness Studio" }).click();
  await expect(page).toHaveURL(/\/projects\/proj_krakow_launch$/);
  expect(requests).toEqual([]);
});
