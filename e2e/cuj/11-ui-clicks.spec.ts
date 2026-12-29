import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { simulateInsecureOrigin } from "../helpers/insecure.ts";
import { uniqueEmail } from "../helpers/ids.ts";

// Everything here is driven by real clicks and typing: no API seeding, no direct page URLs after sign-in.
// The context also behaves like an insecure origin (no crypto.randomUUID), the way the tailnet preview is opened.

async function signInThroughForm(page: Page, name: string): Promise<{ base: string }> {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(uniqueEmail("ui"));
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
  return { base: new URL(page.url()).pathname };
}

async function createFromSidebar(page: Page, buttonName: string, title: string): Promise<string> {
  const before = page.url();
  await page.getByRole("button", { name: buttonName, exact: true }).click();
  await expect.poll(() => page.url()).not.toBe(before);
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  const pageId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  const saved = page.waitForResponse(
    (res) => res.request().method() === "PATCH" && res.url().includes(`/pages/${pageId}`) && res.ok(),
  );
  await page.getByLabel("Page title").fill(title);
  await saved;
  await expect(page.locator(".sb-item", { hasText: title }).first()).toBeVisible();
  return pageId;
}

test.describe("CUJ-11 UI clicks", () => {
  test.beforeEach(async ({ context }) => {
    await simulateInsecureOrigin(context);
  });

  test("changes mode, accent and level in Settings by clicking, and keeps them across reload", async ({ page }) => {
    const { base } = await signInThroughForm(page, "Click Tester");
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(new RegExp(`${base}/settings/appearance$`));

    const html = page.locator("html");
    const dark = page.getByRole("button", { name: "Dark", exact: true });
    await dark.click();
    await expect(dark).toHaveAttribute("aria-pressed", "true");
    await expect(html).toHaveAttribute("data-theme", "dark");

    const purple = page.getByRole("button", { name: "Purple", exact: true });
    await purple.click();
    await expect(purple).toHaveAttribute("aria-pressed", "true");
    await expect(html).toHaveAttribute("data-accent", "purple");

    const level = page.getByRole("button", { name: /Tinted surfaces/ });
    const saved = page.waitForResponse(
      (res) =>
        res.request().method() === "PUT" &&
        new URL(res.url()).pathname === "/api/v1/me/prefs" &&
        (res.request().postData() ?? "").includes('"l3"'),
    );
    await level.click();
    await expect(level).toHaveAttribute("aria-pressed", "true");
    await expect(html).toHaveAttribute("data-accent-level", "l3");
    expect((await saved).ok()).toBe(true);

    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect(html).toHaveAttribute("data-accent", "purple");
    await expect(html).toHaveAttribute("data-accent-level", "l3");
    await expect(page.getByRole("button", { name: "Dark", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Purple", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test("creates pages from the header and the team 'New page' buttons and finds one with search", async ({ page }) => {
    await signInThroughForm(page, "Click Maker");
    const rand = randomBytes(3).toString("hex");

    const firstTitle = `From sidebar ${rand}`;
    const firstId = await createFromSidebar(page, "New page in General", firstTitle);
    await expect(page).toHaveURL(new RegExp(`/p/${firstId}$`));

    const secondTitle = `From header ${rand}`;
    const secondId = await createFromSidebar(page, "New page", secondTitle);
    expect(secondId).not.toBe(firstId);

    // Open the first page again by clicking its sidebar row, then search for the second by title.
    await page.locator(".sb-item", { hasText: firstTitle }).first().click();
    await expect(page).toHaveURL(new RegExp(`/p/${firstId}$`));

    await page.getByRole("button", { name: /^Search/ }).first().click();
    const search = page.getByRole("combobox", { name: "Search" });
    await expect(search).toBeVisible();
    await search.fill(secondTitle);
    const hit = page.locator(".search-hit", { hasText: secondTitle }).first();
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(page).toHaveURL(new RegExp(`/p/${secondId}$`));
  });

  test("uses the account switcher, page actions and trash by clicking", async ({ page }) => {
    await signInThroughForm(page, "Click Cleaner");
    const title = `Trash me ${randomBytes(3).toString("hex")}`;
    await createFromSidebar(page, "New page in General", title);

    await page.getByRole("button", { name: "Page actions" }).click();
    await page.getByRole("menuitem", { name: /Move to Trash/i }).click();
    await expect(page.locator(".sb-item", { hasText: title })).toHaveCount(0);

    await page.getByRole("link", { name: "Trash", exact: true }).click();
    await page.getByRole("button", { name: `Restore ${title}` }).click();
    await page.getByRole("link", { name: "Home" }).click();
    await expect(page.locator(".sb-item", { hasText: title }).first()).toBeVisible();

    await page.locator(".sb-top button").first().click();
    await page.getByRole("button", { name: /^Log out/ }).click();
    await expect(page).toHaveURL(/\/sign-in/);
  });
});
