import { expect, test } from "@playwright/test";

for (const width of [1440, 390, 320]) {
  test(`intelligence core and goal intake at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (entry) => { if (entry.type() === "error") errors.push(entry.text()); });
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    await page.goto("/");
    const core = page.getByRole("group", { name: "Fluxus Intelligence Core" });
    await expect(core.getByRole("link", { name: "Atlas" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await test.info().attach(`dashboard-${width}`, { body: await page.screenshot(), contentType: "image/png" });
    const node = core.getByRole("button", { name: /Inspect Mira/ });
    await node.click();
    await expect(node).toHaveAttribute("aria-pressed", "true");
    await expect(core.getByRole("link", { name: "Mira" })).toHaveAttribute("href", "/agents/ag_market");
    for (const selector of [".quasar-trail", ".quasar-inflow"]) {
      await expect(core.locator(selector).first()).toHaveCSS("animation-name", "none");
    }
    const goal = page.getByRole("textbox", { name: "Ask Fluxus" });
    await page.getByRole("button", { name: "Send goal to Team Lead" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Enter a goal" })).toBeVisible();
    await page.getByRole("button", { name: "Plan next steps" }).click();
    await expect(goal).toBeFocused();
    await expect(goal).toHaveValue(/Help me plan the next steps for .+/);
    await goal.fill("First line");
    await goal.press("Enter");
    await goal.pressSequentially("Second line");
    await expect(goal).toHaveValue("First line\nSecond line");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await goal.press("Control+Enter");
    await expect(page).toHaveURL(/\/projects\/new\?goal=/);
    expect(new URL(page.url()).searchParams.get("goal")).toBe("First line\nSecond line");
    expect(errors).toEqual([]);
  });
}

test("disk trails and inward particles animate and pause with the core", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const core = page.getByRole("group", { name: "Fluxus Intelligence Core" });
  const trail = core.locator(".quasar-trail").first();
  const particle = core.locator(".quasar-inflow").first();
  for (const layer of [trail, particle]) {
    await expect(layer).toHaveCSS("animation-play-state", "running");
    const offset = await layer.evaluate((el) => getComputedStyle(el).strokeDashoffset);
    await expect.poll(() => layer.evaluate((el) => getComputedStyle(el).strokeDashoffset)).not.toBe(offset);
  }
  await page.getByRole("link", { name: "How AI Office works" }).click();
  await expect(page).toHaveURL(/#agent-workflow$/);
  await expect(trail).toHaveCSS("animation-play-state", "paused");
  await expect(particle).toHaveCSS("animation-play-state", "paused");
  await expect(page.getByRole("link", { name: "Create Task", exact: true })).toHaveAttribute("href", "/projects/new");
});
