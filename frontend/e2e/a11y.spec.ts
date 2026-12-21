/**
 * #1391 — WCAG 2.1 AA scan with axe-playwright against the running Next.js
 * dev server. Fails the build on any critical or serious violation, including
 * colour contrast (which jsdom-based Jest tests cannot measure).
 */
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const PAGES = ["/", "/dashboard/user", "/pay", "/history", "/meters/M1"];

for (const path of PAGES) {
  test(`axe: no critical/serious violations on ${path}`, async ({ page }) => {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle").catch(() => undefined);

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();

    const blocking = results.violations
      .filter((v) => v.impact === "critical" || v.impact === "serious")
      .map((v) => `${v.id} (${v.impact}): ${v.help} — ${v.nodes.slice(0, 5).map((n) => n.target.join(" ")).join(", ")}`);

    expect(blocking, blocking.join("\n")).toEqual([]);
  });
}

test("skip link is the first Tab stop and moves focus to the main content", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  const focusedId = await page.evaluate(() => document.activeElement?.id);
  expect(["main-content", "app-content"]).toContain(focusedId);
});
