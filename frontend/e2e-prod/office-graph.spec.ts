import { expect, test } from "@playwright/test";

test("browse older business-wide activity in the simulated Office", async ({page}) => {
  const reads: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/observability")) reads.push(request.url());
  });
  await page.goto("/office");
  const activity = page.locator('[data-activity-scope="business"]');
  await expect(activity.locator("li")).toHaveCount(4);
  await activity.getByRole("button", {name:"Show older simulated activity"}).click();
  await expect.poll(() => activity.locator("li").count()).toBeGreaterThan(4);
  expect(reads).toEqual([]);
});

for (const width of [1440, 390, 320]) {
  test(`inspect and navigate task branches at ${width}px`, async ({ page }) => {
    await page.setViewportSize({width, height:900});
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/office");
    const map = page.getByRole("region", {name:"Dependency map"});
    const node = (title:string) => map.locator(".office-map-node").filter({hasText:title});
    await expect(node("Brand Identity")).toBeVisible();
    await expect(map.getByText("2 running in simulation")).toBeVisible();
    await expect(node("Financial Plan")).toHaveAttribute("data-state", "running");
    await expect(node("Brand Identity")).toHaveAttribute("data-state", "running");
    const stateFilter = map.getByRole("combobox", {name:"Filter map by task state"});
    await stateFilter.selectOption("completed");
    await expect(node("Market Research")).toBeVisible();
    await expect(node("Website Development")).toHaveCount(0);
    await stateFilter.selectOption("");
    await node("Brand Identity").focus();
    await page.keyboard.press("Enter");
    const inspector = map.getByRole("region", {name:"Task inspector"});
    await expect(inspector.getByRole("heading", {name:"Brand Identity"})).toBeVisible();
    await map.getByRole("button", {name:"Collapse branch"}).click();
    await expect(node("Website Development")).toHaveCount(0);
    await map.getByRole("button", {name:"Expand branch"}).click();
    await expect(node("Website Development")).toHaveCount(1);
    await node("Website Development").click();
    await inspector.getByRole("button", {name:"Brand Identity"}).click();
    await expect(node("Brand Identity")).toBeFocused();
    if (width === 1440) {
      await map.getByRole("button", {name:"Zoom in"}).click();
      await map.getByRole("button", {name:"Fit to view"}).click();
    }
    await expect(node("Brand Identity")).toHaveCSS("animation-name", "none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.evaluate(() => document.fonts.ready);
    await map.evaluate(el => el.scrollIntoView({block:"start"}));
    await test.info().attach(`office-${width}`, {body: await page.screenshot(), contentType:"image/png"});
    await page.getByRole("group", {name:"Filter task lanes by agent"}).getByRole("button", {name:/Mira/}).click();
    await expect(map.locator(".office-map-node")).toHaveCount(1);
    await expect(inspector).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
