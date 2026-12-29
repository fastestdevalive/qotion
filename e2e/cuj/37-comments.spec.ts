import { expect, test, type Page } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

async function openNewPage(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1300, height: 850 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(uniqueEmail("cuj37"));
  await page.getByLabel("Name").fill("VO commenter");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/\d+\/w\/[^/]+$/);
  await page.getByRole("button", { name: "New page", exact: true }).first().click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.getByLabel("Page title")).toBeFocused();
}

/** WCAG contrast of the element's (possibly translucent) text colour over the drawer background. */
function contrast(page: Page, selector: string): Promise<number> {
  return page.locator(selector).first().evaluate((element) => {
    const parse = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
    const back = parse(getComputedStyle(element.closest(".page-comments-drawer") as Element).backgroundColor);
    const [r = 0, g = 0, b = 0, a = 1] = parse(getComputedStyle(element).color);
    const luminance = (rgb: number[]) =>
      rgb.slice(0, 3).reduce((sum, channel, i) => {
        const c = channel / 255;
        const linear = c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        return sum + linear * ([0.2126, 0.7152, 0.0722][i] ?? 0);
      }, 0);
    const front = [r, g, b].map((c, i) => c * a + (back[i] ?? 255) * (1 - a));
    const [light, dark] = [luminance(back), luminance(front)].sort((x, y) => y - x) as [number, number];
    return (light + 0.05) / (dark + 0.05);
  });
}

test("CUJ-37: composing, drafts, escape, links, delete and resolve with undo", async ({ page }) => {
  await openNewPage(page);
  const openPanel = page.locator(".topbar").getByRole("button", { name: "Comments", exact: true });
  await openPanel.click();
  const panel = page.getByRole("complementary", { name: "Comments" });
  const composer = panel.getByRole("textbox", { name: "Comment on this page" });
  await expect(composer).toBeFocused();
  await expect(panel).toContainText("No open comments");

  // The draft survives closing the panel.
  await page.keyboard.type("draft");
  await page.getByRole("button", { name: "Close comments" }).click();
  await openPanel.click();
  await expect(composer).toHaveValue("draft");

  // Escape in a filled composer only blurs; the next one closes.
  await composer.press("Escape");
  await expect(composer).not.toBeFocused();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await openPanel.click();

  await composer.fill("a");
  await composer.press("Shift+Enter");
  await composer.pressSequentially("b https://example.com");
  // The server copy replaces the optimistic comment, which would close its menu.
  const saved = page.waitForResponse((res) => res.url().endsWith("/api/v1/comments/threads") && res.request().method() === "POST");
  await composer.press("Enter");
  await saved;
  const body = panel.locator(".comments-body");
  await expect(body.locator('a[href="https://example.com"]')).toBeVisible();
  expect(await body.evaluate((el) => (el as HTMLElement).innerText.split("\n").length)).toBe(2);
  await expect(panel.locator(".comments-item__name")).toHaveText("VO commenter (you)");
  expect(await contrast(page, ".comments-panel .comments-item__time")).toBeGreaterThanOrEqual(3);

  await panel.getByRole("button", { name: "Comment actions" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const edit = panel.getByRole("textbox", { name: "Edit comment" });
  await expect(edit).toBeFocused();
  await page.keyboard.type(" changed");
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await expect(edit).toBeHidden();
  await expect(body).not.toContainText("changed");

  // "@" plus a letter suggests members.
  const reply = panel.getByRole("textbox", { name: "Reply" });
  await reply.click();
  await page.keyboard.type("@V");
  await expect(panel.getByRole("option", { name: "VO commenter" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("listbox")).toBeHidden();
  await expect(panel).toBeVisible();
  await reply.fill("");

  await panel.getByRole("button", { name: "Resolve thread" }).click();
  await expect(panel).toContainText("No open comments");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(body).toBeVisible();

  await panel.getByRole("button", { name: "Comment actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(panel.getByRole("region", { name: "Comment thread" })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(body).toBeVisible();
});

test("CUJ-37: a block comment is focused, quotes the block text, and the page makes room", async ({ page }) => {
  await openNewPage(page);
  await page.locator(".ProseMirror[contenteditable=true] .bn-inline-content").first().click();
  await page.keyboard.type("Quoted paragraph");
  await page.locator(".page-body .bn-editor").getByText("Quoted paragraph").hover();
  await page.locator('.bn-side-menu [data-test="dragHandle"]').click();
  await page.getByRole("menuitem", { name: /^Comment/ }).click();
  const composer = page.getByTestId("inline-composer");
  await expect(composer.getByRole("textbox", { name: "Add a comment" })).toBeFocused();
  await page.keyboard.type("note");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("thread-popover")).toContainText("note");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("thread-popover")).toHaveCount(0);
  await page.locator(".topbar").getByRole("button", { name: "Comments", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Comments" });
  await expect(panel.getByRole("region", { name: "Comment thread" }).getByRole("button", { name: "Quoted paragraph" })).toBeVisible();

  const drawer = await page.getByRole("region", { name: "Comments panel" }).boundingBox();
  const inner = await page.locator(".page-inner").boundingBox();
  expect((inner?.x ?? 0) + (inner?.width ?? 0)).toBeLessThanOrEqual(drawer?.x ?? 0);
});
