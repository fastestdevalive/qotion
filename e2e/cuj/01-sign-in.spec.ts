import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { signIn } from "../helpers/auth.ts";
import { uniqueEmail } from "../helpers/ids.ts";

declare global {
  interface Window {
    __themeLog?: string[];
  }
}

async function fillTestForm(page: Page, email: string, name: string): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test.describe("CUJ-1 sign in", () => {
  test("signs in, lands on the personal workspace, keeps theme across reload and devices", async ({
    page,
    browser,
  }) => {
    const email = uniqueEmail("cuj1");
    const settings = "/u/0/w/x/settings/appearance";

    await page.goto(settings);
    await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(settings)}`);

    await fillTestForm(page, email, "Ada Tester");
    await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+\/settings\/appearance$/);
    const slug = new URL(page.url()).pathname.split("/")[4];
    expect(slug).toBeTruthy();
    expect(new URL(page.url()).pathname).toBe(`/u/0/w/${slug}/settings/appearance`);

    // The last theme change is saved to the server; wait for that PUT before reloading.
    const saved = page.waitForResponse(
      (res) =>
        res.request().method() === "PUT" &&
        new URL(res.url()).pathname === "/api/v1/me/prefs" &&
        (res.request().postData() ?? "").includes('"teal"') &&
        (res.request().postData() ?? "").includes('"dark"'),
    );
    await page.getByRole("button", { name: "Dark" }).click();
    await page.getByRole("button", { name: "Teal" }).click();
    expect((await saved).ok()).toBe(true);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect(html).toHaveAttribute("data-accent", "teal");

    // Every data-theme value seen during load must be dark: no light flash.
    await page.addInitScript(() => {
      window.__themeLog = [];
      const log = window.__themeLog;
      const observer = new MutationObserver(() => {
        const value = document.documentElement.getAttribute("data-theme");
        if (value !== null) log.push(value);
      });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      const initial = document.documentElement.getAttribute("data-theme");
      if (initial !== null) log.push(initial);
    });
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect(html).toHaveAttribute("data-accent", "teal");
    const themeLog = await page.evaluate(() => window.__themeLog ?? []);
    expect(themeLog).not.toContain("light");
    await expect(page.locator('html[data-theme="dark"][data-accent="teal"]')).toHaveCount(1);

    // A new device (fresh context) signing in as the same user gets the server-synced theme.
    const other = await browser.newContext();
    try {
      const signed = await signIn(other, { email, name: "Ada Tester" });
      const otherPage = await other.newPage();
      await otherPage.goto(`/u/${signed.accountIndex}/w/${signed.slug}`);
      await expect(otherPage.locator("html")).toHaveAttribute("data-accent", "teal");
    } finally {
      await other.close();
    }
  });

  test("shows 'Workspace not found' for a workspace the user is not in", async ({ page, context }) => {
    await signIn(context, { email: uniqueEmail("nf"), name: "Nina Foundless" });
    await page.goto("/u/0/w/not-mine");
    await expect(page.getByRole("heading", { name: "Workspace not found" })).toBeVisible();
  });

  test("ignores an off-origin next and lands on the personal workspace", async ({ page }) => {
    await page.goto("/sign-in?next=https://evil.example/");
    await fillTestForm(page, uniqueEmail("evil"), "Eve Next");
    await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
    expect(new URL(page.url()).origin).toBe(new URL(test.info().project.use.baseURL ?? page.url()).origin);
  });

  test("a sixth sign-in on one device says the limit is reached instead of landing on another account", async ({ page, context }) => {
    for (let i = 0; i < 5; i += 1) await signIn(context, { email: uniqueEmail(`full${i}`), name: `Full ${i}` });
    await page.goto("/sign-in");
    await fillTestForm(page, uniqueEmail("sixth"), "Sixth Account");
    await expect(page.getByRole("alert")).toContainText("already has 5 accounts");
    await expect(page).toHaveURL(/\/sign-in/);
  });
});
