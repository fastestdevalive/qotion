import { expect, test, type Locator, type Page } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

async function openComments(page: Page): Promise<{ panel: Locator; composer: Locator }> {
  await page.setViewportSize({ width: 1300, height: 850 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(uniqueEmail("cuj62"));
  await page.getByLabel("Name").fill("VO composer");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/\d+\/w\/[^/]+$/);
  await page.getByRole("button", { name: "New page", exact: true }).first().click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.getByLabel("Page title")).toBeFocused();
  await page.locator(".topbar").getByRole("button", { name: "Comments", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Comments" });
  const composer = panel.getByRole("textbox", { name: "Comment on this page" });
  await expect(composer).toBeFocused();
  return { panel, composer };
}

test("CUJ-62: a comment that fails to send stays in the box", async ({ page, context }) => {
  const { panel, composer } = await openComments(page);
  await page.route("**/api/v1/comments/threads", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }) }),
  );
  await composer.pressSequentially("keep me");
  await composer.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("Couldn't post the comment. Try again.");
  await expect(composer).toHaveValue("keep me", { timeout: 1000 });
  await expect(panel.getByRole("region", { name: "Comment thread" })).toHaveCount(0);
  await expect(panel).not.toContainText("INTERNAL");

  await page.unroute("**/api/v1/comments/threads");
  await context.setOffline(true);
  await composer.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("You're offline. Your comment is still in the box.");
  await expect(composer).toHaveValue("keep me", { timeout: 1000 });
  await context.setOffline(false);
});

test("CUJ-62: a reply that fails to send stays in the Reply box", async ({ page }) => {
  const { panel, composer } = await openComments(page);
  await composer.fill("parent");
  // The reply must go to the saved thread, not to the optimistic one.
  const saved = page.waitForResponse((res) => res.url().endsWith("/api/v1/comments/threads") && res.request().method() === "POST");
  await composer.press("Enter");
  await saved;
  const reply = panel.getByRole("textbox", { name: "Reply" });
  await expect(reply).toBeVisible();
  await page.route("**/api/v1/comments/threads/*/replies", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }) }),
  );
  await reply.fill("keep my reply");
  await reply.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("Couldn't post the comment. Try again.");
  await expect(reply).toHaveValue("keep my reply", { timeout: 1000 });
});

test("CUJ-62: the composer grows, suggests mentions beside the text, enforces the limit and shows a new thread", async ({ page }) => {
  const { panel, composer } = await openComments(page);
  const submit = panel.getByRole("button", { name: "Comment", exact: true });
  await expect(submit).toHaveCount(0);

  await composer.pressSequentially("@V");
  const list = panel.getByRole("listbox", { name: "Mention suggestions" });
  await expect(list).toBeVisible();
  const [boxRect, listRect] = [await composer.boundingBox(), await list.boundingBox()];
  expect(Math.abs((listRect?.y ?? 0) - ((boxRect?.y ?? 0) + (boxRect?.height ?? 0)))).toBeLessThanOrEqual(8);

  await composer.fill("x".repeat(12_500));
  await expect(panel).toContainText("Comments can be up to 4,000 characters");
  await expect(panel).toContainText("12,500 / 4,000");
  await expect(submit).toBeDisabled();

  await composer.fill("a");
  for (let i = 0; i < 10; i += 1) await composer.press("Shift+Enter");
  expect(await composer.evaluate((el) => el.clientHeight >= 200 || el.clientHeight >= el.scrollHeight)).toBe(true);

  // Short enough that the threads overflow the panel, or the in-view check below proves nothing.
  await page.setViewportSize({ width: 1300, height: 600 });
  for (let i = 0; i < 15; i += 1) {
    await composer.fill(`thread ${i}`);
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
  }
  const last = panel.getByRole("region", { name: "Comment thread" }).filter({ hasText: "thread 14" });
  expect(await page.locator(".page-comments-drawer__body").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(last).toBeInViewport();
});

test("CUJ-62: an edit that fails to save keeps the new text in the editor", async ({ page }) => {
  const { panel, composer } = await openComments(page);
  await composer.fill("original");
  const saved = page.waitForResponse((res) => res.url().endsWith("/api/v1/comments/threads") && res.request().method() === "POST");
  await composer.press("Enter");
  await saved;
  await page.route("**/api/v1/comments/*", (route) =>
    route.request().method() === "GET"
      ? route.continue()
      : route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "boom" } }) }),
  );
  await panel.getByRole("button", { name: "Comment actions" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const box = panel.getByRole("textbox", { name: "Edit comment" });
  await box.fill("keep my edit");
  await box.press("Enter");
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(box).toHaveValue("keep my edit");
});
