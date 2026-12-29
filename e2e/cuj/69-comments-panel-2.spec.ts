import { expect, test, type Locator, type Page } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

async function openNewPage(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1300, height: 850 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(uniqueEmail("cuj69"));
  await page.getByLabel("Name").fill("VO panelist");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/\d+\/w\/[^/]+$/);
  await page.getByRole("button", { name: "New page", exact: true }).first().click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.getByLabel("Page title")).toBeFocused();
}

const panelOf = (page: Page): Locator => page.getByRole("complementary", { name: "Comments" });
const commentsButton = (page: Page): Locator => page.getByRole("button", { name: "Comments", exact: true });

async function post(page: Page, text: string): Promise<void> {
  const composer = panelOf(page).getByRole("textbox", { name: "Comment on this page" });
  await composer.fill(text);
  const saved = page.waitForResponse((res) => res.url().endsWith("/api/v1/comments/threads") && res.request().method() === "POST");
  await composer.press("Enter");
  await saved;
}

async function commentOnFirstBlock(page: Page, blockText: string): Promise<void> {
  await page.locator(".ProseMirror[contenteditable=true] .bn-inline-content").first().click();
  await page.keyboard.type(blockText);
  await page.locator(".page-body .bn-editor").getByText(blockText).hover();
  await page.locator('.bn-side-menu [data-test="dragHandle"]').click();
  await page.getByRole("menuitem", { name: /^Comment/ }).click();
  await expect(page.getByTestId("inline-composer").getByRole("textbox", { name: "Add a comment" })).toBeFocused();
  await page.keyboard.type("on the block");
  // Wait for the server copy: it replaces the optimistic comment, which would drop an edit begun before.
  const saved = page.waitForResponse((res) => res.url().endsWith("/api/v1/comments/threads") && res.request().method() === "POST");
  await page.keyboard.press("Enter");
  await saved;
  await expect(page.getByTestId("thread-popover")).toContainText("on the block");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("thread-popover")).toHaveCount(0);
  await commentsButton(page).click();
  await expect(panelOf(page).getByRole("region", { name: "Comment thread" }).filter({ hasText: "on the block" })).toContainText(blockText);
}

test("CUJ-69: count on load covers page and block threads; delete survives a reload", async ({ page }) => {
  await openNewPage(page);
  await commentOnFirstBlock(page, "Anchor text");
  for (const text of ["one", "two", "three"]) await post(page, text);

  await page.reload();
  await expect(commentsButton(page)).toHaveText("Comments4", { timeout: 30_000 });
  await expect(panelOf(page)).toBeHidden();

  await commentsButton(page).click();
  const thread = panelOf(page).getByRole("region", { name: "Comment thread" }).filter({ hasText: "three" });
  await thread.getByRole("button", { name: "Comment actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(thread).toHaveCount(0);
  await page.reload();
  await expect(commentsButton(page)).toHaveText("Comments3", { timeout: 30_000 });
  await commentsButton(page).click();
  await expect(panelOf(page)).toContainText("two");
  await expect(panelOf(page)).not.toContainText("three");
});

test("CUJ-69: header row, relative time, focus after edit and delete, deleted block", async ({ page }) => {
  await openNewPage(page);
  await commentOnFirstBlock(page, "Doomed block");
  const panel = panelOf(page);
  await expect(panel.locator(".comments-item__time")).toHaveText(/just now|m ago/);
  await expect(panel.locator(".comments-item__time")).toHaveAttribute("title", /\d{4}/);
  const resolve = await panel.getByRole("button", { name: "Resolve thread" }).boundingBox();
  const author = await panel.locator(".comments-item__name").boundingBox();
  expect(Math.abs((resolve?.y ?? 0) - (author?.y ?? 100))).toBeLessThanOrEqual(4);

  const editButton = panel.getByRole("button", { name: "Comment actions" });
  const startEdit = async () => {
    await editButton.click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
  };
  await startEdit();
  await expect(panel.getByRole("textbox", { name: "Edit comment" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editButton).toBeFocused();
  await startEdit();
  await panel.getByRole("region", { name: "Comment thread" }).getByRole("button", { name: "Cancel" }).click();
  await expect(editButton).toBeFocused();

  await page.locator(".page-body .bn-editor").getByText("Doomed block").hover();
  await page.locator('.bn-side-menu [data-test="dragHandle"]').click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(panel.getByText("Block deleted")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Show block" })).toHaveCount(0);

  // The thread has one comment, so deleting it removes the thread: focus goes to the page composer.
  await panel.getByRole("button", { name: "Comment actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(panel.getByRole("textbox", { name: "Comment on this page" })).toBeFocused();
});

test("CUJ-69: delete inside a thread focuses Reply; a failed post shows no error code", async ({ page }) => {
  await openNewPage(page);
  await commentsButton(page).click();
  await post(page, "first");
  const panel = panelOf(page);
  const reply = panel.getByRole("textbox", { name: "Reply" });
  await reply.fill("second");
  const replied = page.waitForResponse((res) => res.url().endsWith("/replies"));
  await reply.press("Enter");
  await replied;
  await expect(panel.getByRole("button", { name: "Comment actions" })).toHaveCount(2);
  await panel.getByRole("button", { name: "Comment actions" }).last().click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(reply).toBeFocused();

  await page.route("**/api/v1/comments/threads", (route) =>
    route.fulfill({ status: 500, json: { error: { code: "INTERNAL", message: "Something went wrong" } } }),
  );
  const composer = panel.getByRole("textbox", { name: "Comment on this page" });
  await composer.fill("boom");
  await composer.press("Enter");
  await expect(panel.getByRole("alert").getByRole("button", { name: "Dismiss" })).toBeVisible();
  await expect(page.getByText(/INTERNAL|HTTP_ERROR/)).toHaveCount(0);
});

test("CUJ-69: a database page shows its comment count on load", async ({ page }) => {
  await openNewPage(page);
  await page.locator(".ProseMirror[contenteditable=true] .bn-inline-content").first().click();
  await page.keyboard.type("/database");
  await page.getByRole("option", { name: /Full-page database/i }).first().click();
  await expect(page.locator(".database")).toBeVisible();
  await expect(commentsButton(page)).toBeVisible();
  await commentsButton(page).click();
  await post(page, "about the data");
  await page.reload();
  await expect(commentsButton(page)).toHaveText("Comments1", { timeout: 30_000 });
});
