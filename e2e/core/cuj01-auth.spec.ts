// Core CUJ 1: sign out wipes local data, back/offline show nothing private, two accounts (/u/0, /u/1) are isolated.
// Not repeated here: other-tab sign-out and later-index handling (e2e/cuj/76-accounts), sign-in/next/limit (01, 43).
import { expect as baseExpect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

const expect = baseExpect.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 180_000 });

async function submitSignIn(page: Page, email: string, name: string): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/\d\/w\/[^/]+$/);
}

async function signInUi(page: Page, email: string, name: string): Promise<string> {
  await page.goto("/sign-in");
  await submitSignIn(page, email, name);
  return new URL(page.url()).pathname;
}

async function openSwitcher(page: Page): Promise<void> {
  await page.locator(".account-switcher__trigger").click();
}

async function addAccountUi(page: Page, email: string, name: string): Promise<string> {
  await openSwitcher(page);
  await page.getByRole("link", { name: "Add another account" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/1\/w\//);
  await openSwitcher(page);
  await page.locator(".account-switcher__popover").getByRole("link", { name: `${name}'s workspace` }).click();
  await expect(page.locator(".account-switcher__trigger")).toContainText(`${name}'s workspace`);
  return new URL(page.url()).pathname.split("/").slice(0, 5).join("/");
}

/** Creates a page with a title and body through the UI and waits until the server has the title. */
async function createPage(page: Page, title: string, body: string): Promise<string> {
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/pages/") && r.ok());
  await page.getByLabel("Page title").fill(title);
  await saved;
  const editor = page.locator(".page-body [contenteditable]").first();
  await editor.click();
  await page.keyboard.type(body);
  await expect(editor).toContainText(body);
  return new URL(page.url()).pathname;
}

interface LocalData {
  dbs: string[];
  storage: string;
}

async function localData(page: Page): Promise<LocalData> {
  return await page.evaluate(async () => {
    const dbs = (await indexedDB.databases()).map((d) => d.name ?? "");
    const storage = JSON.stringify(Object.entries(localStorage)) + JSON.stringify(Object.entries(sessionStorage));
    return { dbs, storage };
  });
}

/** Every Cache Storage body that contains `needle`. */
async function cachedHits(page: Page, needle: string): Promise<string[]> {
  return await page.evaluate(async (text) => {
    const hits: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        const res = await cache.match(req);
        if (res !== undefined && (await res.text()).includes(text)) hits.push(`${name} ${req.url}`);
      }
    }
    return hits;
  }, needle);
}

async function userIdOf(page: Page, email: string): Promise<string> {
  const res = await page.context().request.get("/api/v1/accounts");
  const body = (await res.json()) as { accounts: { email: string; userId: string }[] };
  const found = body.accounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`no account ${email}`);
  return found.userId;
}

test("two accounts stay isolated; logging out one wipes only its local data", async ({ page }) => {
  const stamp = Date.now();
  const aEmail = uniqueEmail("core01-a");
  const bEmail = uniqueEmail("core01-b");
  const aHome = (await signInUi(page, aEmail, "Alpha")).replace(/\/$/, "");
  const aPage = await createPage(page, `alpha-secret-${stamp}`, `alpha-body-${stamp}`);
  await page.goto(aHome);
  const bHome = await addAccountUi(page, bEmail, "Bravo");
  expect(bHome).toMatch(/^\/u\/1\/w\//);
  const bPage = await createPage(page, `bravo-secret-${stamp}`, `bravo-body-${stamp}`);
  const aId = await userIdOf(page, aEmail);
  const bId = await userIdOf(page, bEmail);

  await test.step("switching by clicking shows only that account's pages", async () => {
    const sidebar = page.getByRole("navigation", { name: "Sidebar" });
    await openSwitcher(page);
    await page.locator(".account-switcher__popover").getByRole("link", { name: "Alpha's workspace" }).click();
    await expect(page).toHaveURL(new RegExp(aHome));
    await expect(sidebar.getByText(`alpha-secret-${stamp}`)).toBeVisible();
    await expect(sidebar.getByText(`bravo-secret-${stamp}`)).toHaveCount(0);
    await openSwitcher(page);
    await page.locator(".account-switcher__popover").getByRole("link", { name: "Bravo's workspace" }).click();
    await expect(page).toHaveURL(new RegExp(bHome));
    await expect(sidebar.getByText(`bravo-secret-${stamp}`)).toBeVisible();
    await expect(sidebar.getByText(`alpha-secret-${stamp}`)).toHaveCount(0);
  });

  await test.step("account 1 cannot open account 0's page", async () => {
    await page.goto(aPage.replace(/^\/u\/0\/w\/[^/]+/, bHome));
    await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
    await expect(page.getByText(`alpha-body-${stamp}`)).toHaveCount(0);
  });

  await test.step("log out account 1 only", async () => {
    await page.goto(bPage);
    await expect(page.getByText(`bravo-body-${stamp}`)).toBeVisible();
    expect((await localData(page)).dbs.some((n) => n.includes(bId))).toBe(true);
    await openSwitcher(page);
    await page.getByRole("button", { name: `Log out ${bEmail}` }).click();
    await expect(page).toHaveURL(/\/u\/0\/w\//);
    await expect(page.getByText(`bravo-body-${stamp}`)).toHaveCount(0);
    await expect.poll(async () => (await localData(page)).dbs.filter((n) => n.includes(bId))).toEqual([]);
    const after = await localData(page);
    expect(after.storage).not.toContain(bId);
    expect(after.storage).not.toContain(`bravo-secret-${stamp}`);
    expect(after.dbs.some((n) => n.includes(aId))).toBe(true);
    expect(await cachedHits(page, `bravo-secret-${stamp}`)).toEqual([]);
  });

  await test.step("back button and the old URL show nothing of account 1; account 0 still works", async () => {
    for (let i = 0; i < 4; i += 1) {
      await page.goBack();
      await page.waitForLoadState("networkidle");
      await expect(page.getByText(`bravo-secret-${stamp}`)).toHaveCount(0);
      await expect(page.getByText(`bravo-body-${stamp}`)).toHaveCount(0);
    }
    await page.goto(bPage);
    await expect(page).toHaveURL(/\/sign-in/);
    await page.goto(aPage);
    await expect(page.getByText(`alpha-body-${stamp}`)).toBeVisible();
  });
});

test("logging out the only account wipes local data; back, reload and offline show nothing private", async ({ page, context }) => {
  const stamp = Date.now();
  const email = uniqueEmail("core01-solo");
  const home = await signInUi(page, email, "Solo");
  const url = await createPage(page, `solo-secret-${stamp}`, `solo-body-${stamp}`);
  const userId = await userIdOf(page, email);
  // Let the service worker take control and cache the page once, so the wipe has something to remove.
  await page.evaluate(async () => {
    if ("serviceWorker" in navigator) await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect(page.getByText(`solo-body-${stamp}`)).toBeVisible();
  await page.goto(home);
  await page.goto(url);
  await expect(page.getByText(`solo-body-${stamp}`)).toBeVisible();

  await openSwitcher(page);
  await page.getByRole("button", { name: `Log out ${email}` }).click();
  await expect(page).toHaveURL(/\/sign-in/);

  const privateGone = async (): Promise<void> => {
    await expect(page.getByText(`solo-secret-${stamp}`)).toHaveCount(0);
    await expect(page.getByText(`solo-body-${stamp}`)).toHaveCount(0);
  };
  await expect.poll(async () => (await localData(page)).dbs.filter((n) => n.includes(userId))).toEqual([]);
  const after = await localData(page);
  expect(after.storage).not.toContain(userId);
  expect(after.storage).not.toContain(`solo-secret-${stamp}`);
  expect(await cachedHits(page, `solo-secret-${stamp}`)).toEqual([]);

  for (let i = 0; i < 3; i += 1) {
    await page.goBack();
    await page.waitForLoadState("networkidle");
    await privateGone();
  }
  await page.goto(url);
  await expect(page).toHaveURL(/\/sign-in/);
  await privateGone();
  const api = await context.request.get("/api/v1/workspaces", { headers: { "X-TN-Account": "0", "X-TN-User": userId } });
  expect(api.status()).toBe(401);

  await context.setOffline(true);
  await page.goto(url).catch(() => undefined);
  await page.waitForTimeout(3000);
  await privateGone();
  await context.setOffline(false);

  await test.step("signing in again brings the page back", async () => {
    await signInUi(page, email, "Solo");
    await page.goto(url.replace(/^\/u\/\d/, "/u/0"));
    await expect(page.getByText(`solo-body-${stamp}`)).toBeVisible();
  });
});

test("log out of all accounts leaves no local user data", async ({ page }) => {
  const aEmail = uniqueEmail("core01-x");
  const bEmail = uniqueEmail("core01-y");
  const aHome = await signInUi(page, aEmail, "Xavier");
  await addAccountUi(page, bEmail, "Yolanda");
  const ids = [await userIdOf(page, aEmail), await userIdOf(page, bEmail)];
  await openSwitcher(page);
  await page.getByRole("button", { name: "Log out of all accounts" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  for (const id of ids) {
    await expect.poll(async () => (await localData(page)).dbs.filter((n) => n.includes(id))).toEqual([]);
    expect((await localData(page)).storage).not.toContain(id);
  }
  await page.goto(aHome);
  await expect(page).toHaveURL(/\/sign-in/);
});
