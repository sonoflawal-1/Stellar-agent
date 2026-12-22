import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const baseUrl = process.env.DASHBOARD_TEST_URL ?? "http://127.0.0.1:3000";

for (const path of ["/app", "/app/#jobs", "/app/#agents"]) {
  test(`main view ${path} has no serious or critical axe violations`, async ({ page }) => {
    await page.goto(`${baseUrl}${path}`);
    await page.waitForLoadState("networkidle");

    const results = await new AxeBuilder({ page }).analyze();
    const severe = results.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    );

    expect(severe, severe.map((violation) => violation.id).join(", ")).toEqual([]);
  });
}
