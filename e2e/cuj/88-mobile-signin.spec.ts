import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { signIn } from "../helpers/auth.ts";
import { uniqueEmail } from "../helpers/ids.ts";
import { iphone14, pixel7 } from "../helpers/mobile.ts";

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  await expect(locator).toBeVisible();
  const rect = await locator.boundingBox();
  if (rect === null) throw new Error("no bounding box");
  return rect;
}

async function height(locator: Locator): Promise<number> {
  return (await box(locator)).height;
}

/** An owner creates a shared workspace and a link invite through the API; returns the link's path. */
async function createInvitePath(page: Page): Promise<string> {
  const owner = await signIn(page.context(), { email: uniqueEmail("m88-owner"), name: "Owner" });
  const origin = new URL(process.env["BASE_URL"] ?? "http://localhost:4319/").origin;
  const headers = { Origin: origin, "X-TN-Account": String(owner.accountIndex), "X-TN-User": owner.userId };
  const created = await page.context().request.post("/api/v1/workspaces", { headers, data: { name: "Acme" } });
  expect(created.ok(), await created.text()).toBe(true);
  const { workspace } = (await created.json()) as { workspace: { id: string } };
  const invited = await page.context().request.post(`/api/v1/workspaces/${workspace.id}/invitations`, {
    headers,
    data: { role: "member", mode: "any" },
  });
  expect(invited.ok(), await invited.text()).toBe(true);
  const { link } = (await invited.json()) as { link: string };
  await page.context().clearCookies();
  return new URL(link).pathname;
}

for (const [device, profile] of [
  ["Pixel 7", pixel7],
  ["iPhone 14", iphone14],
] as const) {
  test.describe(`mobile sign-in, invite and 404 (${device})`, () => {
    test.use(profile);

    test("sign-in controls are 48px and the page fills the screen", async ({ page }) => {
      await page.goto("/sign-in");
      for (const control of [
        page.getByRole("button", { name: "Continue with Google" }),
        page.getByLabel("Email"),
        page.getByLabel("Name"),
        page.getByRole("button", { name: "Sign in", exact: true }),
      ]) {
        expect(await height(control)).toBeGreaterThanOrEqual(48);
      }
      const fills = await page
        .locator(".sign-in")
        .evaluate((el) => parseFloat(getComputedStyle(el).minHeight) - window.innerHeight);
      expect(Math.abs(fills)).toBeLessThanOrEqual(1);
    });

    test("the bare 404 has a centred primary button and does not scroll", async ({ page }) => {
      await page.goto("/nope/x");
      const action = page.getByRole("link", { name: "Go to workspace" });
      const rect = await box(action);
      const inner = await page.evaluate(() => window.innerWidth);
      expect(rect.height).toBeGreaterThanOrEqual(48);
      expect(rect.width).toBeGreaterThanOrEqual(200);
      expect(Math.abs(rect.x + rect.width / 2 - inner / 2)).toBeLessThanOrEqual(2);
      expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
      await action.tap();
      await expect(page).not.toHaveURL(/\/nope\//);
    });

    test("a missing page inside the workspace has a 48px way home", async ({ page, context }) => {
      const user = await signIn(context, { email: uniqueEmail("m88-missing"), name: "M" });
      await page.goto(`/u/${user.accountIndex}/w/${user.slug}/p/00000000-0000-7000-8000-000000000000`);
      expect(await height(page.getByRole("link", { name: "Go to Home" }))).toBeGreaterThanOrEqual(48);
    });

    test("the invite screen is full-bleed with Join pinned near the bottom", async ({ page, context }) => {
      const invitePath = await createInvitePath(page);
      await signIn(context, { email: uniqueEmail("m88-invitee"), name: "Invitee" });
      await page.goto(invitePath);
      const join = page.getByRole("button", { name: "Join", exact: true });
      const rect = await box(join);
      const view = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      expect(rect.height).toBeGreaterThanOrEqual(48);
      expect(rect.width).toBeGreaterThanOrEqual(view.width - 48);
      expect(rect.y + rect.height).toBeGreaterThanOrEqual(view.height - 120);
      expect(await height(page.getByLabel("Account"))).toBeGreaterThanOrEqual(48);
      await expect(page.locator(".invite__email")).toBeVisible();
      await expect(page.locator(".invite__card")).toHaveCSS("border-top-width", "0px");
      await join.tap();
      await expect(page).toHaveURL(/\/u\/\d+\/w\/[^/]+$/);
    });
  });
}

test.describe("desktop sign-in and 404 are unchanged", () => {
  test.use({ viewport: { width: 1300, height: 850 } });

  test("keeps the compact controls", async ({ page }) => {
    await page.goto("/sign-in");
    expect(await height(page.getByRole("button", { name: "Sign in", exact: true }))).toBe(40);
    expect(await height(page.getByLabel("Email"))).toBe(40);
    await page.goto("/nope/x");
    expect(await height(page.getByRole("link", { name: "Go to workspace" }))).toBeLessThan(40);
  });
});
