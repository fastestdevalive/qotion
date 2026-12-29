import { expect, test, type Page } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

const MOD = process.platform === "darwin" ? "Meta" : "Control";

async function newPage(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(uniqueEmail("cuj34"));
  await page.getByLabel("Name").fill("Editor Tester");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
  await page.getByRole("button", { name: "New page", exact: true }).first().click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.locator(".ProseMirror[contenteditable=true]").first()).toBeVisible();
  // A new page puts the caret in its empty title; wait for that so it cannot steal focus from the body later.
  await expect(page.getByLabel("Page title")).toBeFocused();
  await page.locator(".ProseMirror .bn-inline-content").first().click();
}

async function line(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text, { delay: 20 });
  await page.keyboard.press("Enter");
}

const style = (page: Page, selector: string, prop: string): Promise<string> => {
  const [target = "", pseudo = ""] = selector.split("::");
  return page.locator(target).first().evaluate((el, args) => getComputedStyle(el, args.pseudo || null).getPropertyValue(args.prop), {
    prop,
    pseudo: pseudo === "" ? "" : `::${pseudo}`,
  });
};

test.describe("CUJ-34 editor basics", () => {
  test("headings, quote, toggle, inline code and placeholder look like Notion", async ({ page }) => {
    await newPage(page);
    expect(await style(page, ".ProseMirror .bn-block-content::after", "font-style")).toBe("normal");
    expect(await style(page, ".ProseMirror .bn-block-content::after", "content")).toContain("Write, or press '/'");
    await line(page, "# a");
    await line(page, "## b");
    await line(page, "### c");
    await line(page, "plain `snip` text");
    await line(page, '" quoted');
    await page.keyboard.press("Enter");
    await page.keyboard.type("> folded", { delay: 20 });

    for (const [tag, min] of [["h1", 28], ["h2", 22], ["h3", 19]] as const) {
      expect(parseFloat(await style(page, `.ProseMirror ${tag}`, "font-size"))).toBeGreaterThanOrEqual(min);
    }
    expect(await style(page, ".ProseMirror code", "background-color")).not.toBe("rgba(0, 0, 0, 0)");
    const paragraph = await style(page, '.ProseMirror [data-content-type="paragraph"] .bn-inline-content', "color");
    expect(await style(page, ".ProseMirror blockquote", "color")).toBe(paragraph);
    await expect(page.locator('.ProseMirror [data-content-type="toggleListItem"]')).toContainText("folded");
  });

  test("undo, redo, divider and checkbox keep the typed text", async ({ page }) => {
    await newPage(page);
    const editor = page.locator(".ProseMirror").first();
    await page.keyboard.type("abc", { delay: 20 });
    await page.keyboard.press(`${MOD}+z`);
    await expect(editor).not.toContainText("abc");
    await page.keyboard.press(`${MOD}+Shift+z`);
    await expect(editor).toContainText("abc");

    await page.keyboard.press("Enter");
    await page.keyboard.type("---after divider", { delay: 20 });
    await expect(editor.locator("hr")).toHaveCount(1);
    await expect(editor.locator('.bn-block-outer:has(hr) + .bn-block-outer [data-content-type="paragraph"]')).toContainText("after divider");

    await page.keyboard.press("Enter");
    await page.keyboard.type("[] a", { delay: 20 });
    await editor.locator("input[type=checkbox]").click();
    await expect(editor.locator("input[type=checkbox]")).toBeChecked();
    await page.keyboard.type("Z", { delay: 20 });
    await expect(editor.locator('[data-content-type="checkListItem"]')).toHaveText("aZ");
  });

  test("Enter leaves empty list items and a click below a code block continues the page", async ({ page }) => {
    await newPage(page);
    const editor = page.locator(".ProseMirror").first();
    await line(page, "- p");
    await page.keyboard.press("Tab");
    await line(page, "c");
    await page.keyboard.press("Enter");
    await page.keyboard.type("top", { delay: 20 });
    const top = editor.locator(".bn-block-group").first().locator(":scope > .bn-block-outer > .bn-block > .bn-block-content");
    await expect(top.filter({ hasText: "top" })).toHaveAttribute("data-content-type", "bulletListItem");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("text", { delay: 20 });
    await expect(top.filter({ hasText: "text" })).toHaveAttribute("data-content-type", "paragraph");

    await page.keyboard.press("Enter");
    await page.keyboard.type("``` x = 1", { delay: 20 });
    const code = editor.locator('[data-content-type="codeBlock"]');
    await expect(code).toContainText("x = 1");
    const box = await code.boundingBox();
    if (box === null) throw new Error("no code block box");
    await page.mouse.click(box.x + 40, box.y + box.height + 100);
    await page.keyboard.type("after", { delay: 20 });
    await expect(editor.locator('[data-content-type="paragraph"]').filter({ hasText: "after" })).toHaveCount(1);
    await expect(code).not.toContainText("after");
  });
});
