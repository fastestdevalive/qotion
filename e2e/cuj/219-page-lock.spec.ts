// A page locked with a password: lock, reload, wrong password, unlock, edits from two tabs, new password, remove
import { expect, test, type Page } from "@playwright/test";
import { body, newPage, openB, team, type Team } from "../core/cuj08-helpers.ts";

test.use({ viewport: { width: 1470, height: 956 } });
test.setTimeout(180_000);

const PASSWORD = "correct horse battery";
const NEXT_PASSWORD = "staple the battery";
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const lockScreen = (page: Page) => page.getByText("This page is locked", { exact: true });
const status = (page: Page) => page.locator(".lock-status__text");
const urlOf = (t: Team, pageId: string): string => `/u/${t.a.accountIndex}/w/${t.slug}/p/${pageId}`;

async function menu(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: "Page actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

async function lock(page: Page, password = PASSWORD): Promise<void> {
  await menu(page, "Lock with a password");
  const dialog = page.getByRole("dialog", { name: "Lock with a password" });
  await dialog.getByLabel("Password", { exact: true }).fill(password);
  await dialog.getByLabel("Repeat the password").fill(password);
  await dialog.getByRole("button", { name: "Lock page" }).click();
  await expect(status(page)).toContainText("Unlocked in this tab");
}

async function unlock(page: Page, password: string): Promise<void> {
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
}

/** Types at the end of the body */
async function append(page: Page, text: string): Promise<void> {
  await body(page).locator(".bn-inline-content").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

async function removeLock(page: Page): Promise<void> {
  await menu(page, "Remove lock");
  await page.getByRole("dialog", { name: "Remove lock?" }).getByRole("button", { name: "Remove lock" }).click();
  await expect(status(page)).toHaveCount(0);
}

/** Pastes or drops a file at the end of the body */
async function give(page: Page, how: "paste" | "drop", name: string): Promise<void> {
  const last = body(page).locator(".bn-block-outer").last();
  await last.evaluate(
    (el, { type, file }) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(file.base64), (ch) => ch.charCodeAt(0))], file.name, { type: "image/png" }));
      const { left, bottom } = el.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true };
      const event = type === "paste" ? new ClipboardEvent("paste", { ...init, clipboardData: data }) : new DragEvent("drop", { ...init, dataTransfer: data, clientX: left + 40, clientY: bottom - 2 });
      el.dispatchEvent(event);
    },
    { type: how, file: { name, base64: PIXEL } },
  );
}

/** Names of the IndexedDB databases that hold a copy of the page */
const copiesOf = (page: Page, pageId: string): Promise<string[]> =>
  page.evaluate(async (id) => (await indexedDB.databases()).flatMap(({ name }) => (name?.includes(id) === true ? [name] : [])), pageId);

test("lock, reload, unlock, edit in two tabs, change the password, remove the lock", async ({ page, context }) => {
  const t = await team(context, "c219a");
  const pageId = await newPage(page, t, "Diary");
  await page.keyboard.type("first line");
  await lock(page);
  await expect(body(page)).toContainText("first line");
  await expect(page.getByRole("button", { name: "Comments", exact: true })).toHaveCount(0);
  await append(page, " typed while open");
  await expect(status(page)).toContainText("Saved");
  await expect.poll(() => copiesOf(page, pageId)).toEqual([]);

  await page.reload();
  await expect(lockScreen(page)).toBeVisible();
  await expect(body(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Diary");
  await unlock(page, "not the password");
  await expect(page.getByRole("alert")).toHaveText("Wrong password.");
  await unlock(page, PASSWORD);
  await expect(body(page)).toContainText("first line typed while open");

  const second = await context.newPage();
  await second.goto(urlOf(t, pageId));
  await unlock(second, PASSWORD);
  await expect(body(second)).toContainText("first line");
  await Promise.all([append(page, " AAA"), append(second, " BBB")]);
  for (const tab of [page, second]) await expect(status(tab)).toContainText("Saved");
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(body(page)).toContainText("AAA");
  await expect(body(page)).toContainText("BBB");

  await menu(page, "Change password");
  const change = page.getByRole("dialog", { name: "Change password" });
  await change.getByLabel("Current password").fill(PASSWORD);
  await change.getByLabel("New password", { exact: true }).fill(NEXT_PASSWORD);
  await change.getByLabel("Repeat the new password").fill(NEXT_PASSWORD);
  await change.getByRole("button", { name: "Change password" }).click();
  await expect(change).toHaveCount(0);

  await page.getByRole("button", { name: "Lock now" }).click();
  await expect(lockScreen(page)).toBeVisible();
  await unlock(page, PASSWORD);
  await expect(page.getByRole("alert")).toHaveText("Wrong password.");
  await unlock(page, NEXT_PASSWORD);
  await expect(body(page)).toContainText("BBB");

  // The second tab still has the page open when the lock goes; what it types then must arrive too
  await menu(page, "Remove lock");
  await page.getByRole("dialog", { name: "Remove lock?" }).getByRole("button", { name: "Remove lock" }).click();
  await expect(status(page)).toHaveCount(0);
  await expect(body(page)).toContainText("AAA");
  await expect(body(page)).toContainText("BBB");
  await expect(status(second)).toHaveCount(0);
  await append(second, " after");
  await expect(body(page)).toContainText("after");
  await page.reload();
  await expect(body(page)).toContainText("after");
});

test("an open tab of somebody else closes, and what it typed offline is added at the next unlock", async ({ page, context, browser }) => {
  const t = await team(context, "c219b");
  const pageId = await newPage(page, t, "Shared diary");
  await page.keyboard.type("shared line");
  const bob = await openB(browser, t, pageId);
  await expect(body(bob.page)).toContainText("shared line");
  await bob.ctx.setOffline(true);
  await append(bob.page, " from the train");
  await lock(page);
  await bob.ctx.setOffline(false);

  await expect(lockScreen(bob.page)).toBeVisible({ timeout: 30_000 });
  await expect(bob.page.getByRole("status").filter({ hasText: "This browser has edits" })).toBeVisible();
  await unlock(bob.page, PASSWORD);
  await expect(body(bob.page)).toContainText("shared line from the train");
  await expect(status(bob.page)).toContainText("Saved");
  await expect.poll(() => copiesOf(bob.page, pageId)).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(body(page)).toContainText("from the train");
  await bob.ctx.close();
});

test("a page with comments is not locked, and says what to remove", async ({ page, context }) => {
  const t = await team(context, "c219c");
  await newPage(page, t, "Discussed");
  await page.keyboard.type("a line");
  await page.getByRole("button", { name: "Add comment" }).click();
  await page.keyboard.type("a remark");
  await page.keyboard.press("Enter");
  await expect(page.getByText("a remark")).toBeVisible();
  await menu(page, "Lock with a password");
  const dialog = page.getByRole("dialog", { name: "Lock with a password" });
  await expect(dialog.getByRole("alert")).toContainText("comments, including resolved ones");
  await expect(dialog.getByLabel("Password", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Lock page" })).toHaveCount(0);
});

test("a page with an uploaded image is not locked, and a locked page takes no file", async ({ page, context }) => {
  const t = await team(context, "c219d");
  await newPage(page, t, "Trip");
  await page.keyboard.type("harbour");
  await give(page, "paste", "harbour.png");
  await expect(body(page).locator('[data-content-type="image"] img')).toBeVisible();
  await menu(page, "Lock with a password");
  const dialog = page.getByRole("dialog", { name: "Lock with a password" });
  await expect(dialog.getByRole("alert")).toContainText("uploaded images and files");
  await expect(dialog.getByLabel("Password", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();

  await newPage(page, t, "Diary");
  await page.keyboard.type("first line");
  await lock(page);
  const uploads: string[] = [];
  page.on("request", (request) => request.method() !== "GET" && request.url().includes("/files") && uploads.push(request.url()));
  for (const how of ["paste", "drop"] as const) {
    await give(page, how, "secret.png");
    await expect(page.getByText("Files can't be added to a locked page").first()).toBeVisible();
  }
  await body(page).locator(".bn-inline-content").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/image");
  await page.getByRole("option", { name: /^Image/ }).click();
  await expect(page.getByRole("tab", { name: "Embed" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Upload" })).toHaveCount(0);
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await expect(body(page).locator('[data-content-type="image"] img')).toHaveCount(0);
  expect(uploads).toEqual([]);
});

test("a member who may not delete a shared page is not offered to lock it", async ({ page, context, browser }) => {
  const t = await team(context, "c219e");
  const pageId = await newPage(page, t, "Plan");
  const bob = await openB(browser, t, pageId);
  for (const [tab, count] of [[page, 1], [bob.page, 0]] as const) {
    await tab.getByRole("button", { name: "Page actions" }).click();
    await expect(tab.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
    await expect(tab.getByRole("menuitem", { name: "Lock with a password" })).toHaveCount(count);
  }
  await bob.ctx.close();
});

test("edits put aside under an earlier lock ask for its password, or are discarded", async ({ page, context }) => {
  const t = await team(context, "c219f");
  await page.clock.install();
  const pageId = await newPage(page, t, "Diary");
  await page.keyboard.type("first line");
  await lock(page);
  await expect(status(page)).toContainText("Saved");
  await page.route("**/lock/body", (route) => route.abort());
  await append(page, " never sent");
  await page.clock.fastForward("20:00");
  await expect(lockScreen(page)).toBeVisible();

  const second = await context.newPage();
  await second.goto(urlOf(t, pageId));
  await unlock(second, PASSWORD);
  await removeLock(second);
  await expect(page.getByText("The lock of this page was removed before they could be saved.")).toBeVisible();
  await lock(second, NEXT_PASSWORD);

  await page.unroute("**/lock/body");
  await expect(lockScreen(page)).toBeVisible();
  await unlock(page, "not the password");
  await expect(page.getByRole("alert")).toHaveText("Wrong password.");
  await unlock(page, NEXT_PASSWORD);
  await expect(page.getByRole("alert")).toContainText("They need the earlier password");
  await page.getByRole("button", { name: "Discard the edits and unlock" }).click();
  await page.getByRole("dialog", { name: "Discard unsaved edits?" }).getByRole("button", { name: "Discard edits" }).click();
  await expect(body(page)).toContainText("first line");
  await expect(body(page)).not.toContainText("never sent");
});
