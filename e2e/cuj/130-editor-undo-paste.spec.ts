import { expect, test, type Locator, type Page } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";

async function newPage(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(uniqueEmail("cuj130"));
  await page.getByLabel("Name").fill("Undo Tester");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
  await page.getByRole("button", { name: "New page", exact: true }).first().click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.getByLabel("Page title")).toBeFocused();
  const editor = page.locator(".ProseMirror[contenteditable=true]").first();
  await editor.locator(".bn-inline-content").first().click();
  return editor;
}

/** 200x200: large enough that a click on the image misses its resize handles. */
const BIG_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAMgAAADICAIAAAAiOjnJAAABeElEQVR42u3SMQ0AAAgEsZeGNKQhDRMMDE2q4HKpHjgXCTAWxsJYYCyMhbHAWBgLY4GxMBbGAmNhLIwFxsJYGAuMhbEwFhgLY2EsMBbGwlhgLIyFscBYGAtjgbEwFsYCY2EsjAXGwlgYC4yFsTAWGAtjYSwwFsbCWGAsjIWxwFgYC2OBsTAWxgJjYSyMBcbCWBgLjIWxMBYYC2NhLDAWxsJYYCyMhbHAWBgLY4GxMBbGAmNhLIyFsVTAWBgLY4GxMBbGAmNhLIwFxsJYGAuMhbEwFhgLY2EsMBbGwlhgLIyFscBYGAtjgbEwFsYCY2EsjAXGwlgYC4yFsTAWGAtjYSwwFsbCWGAsjIWxwFgYC2OBsTAWxgJjYSyMBcbCWBgLjIWxMBYYC2NhLDAWxsJYYCyMhbHAWBgLY4GxMBbGAmNhLIwFxsJYGAtjqYCxMBbGAmNhLIwFxsJYGAuMhbEwFhgLY2EsMBbGwlhgLIyFscBYGAtjgbH4ZgHx2223nE0ucAAAAABJRU5ErkJggg==";

/** A real clipboard paste needs OS permissions; a synthetic paste event with a File takes the same handlers. */
async function pastePng(target: Locator, png = PNG): Promise<void> {
  await target.evaluate((el, base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "shot.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, png);
}

async function press(page: Page, key: string, times: number): Promise<void> {
  for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
}

test.describe("CUJ-130 undo steps and pasted images", () => {
  test("one undo removes one step of typing, not the page", async ({ page }) => {
    const editor = await newPage(page);
    const type = (text: string): Promise<void> => page.keyboard.type(text, { delay: 90 });
    await type("Meeting notes");
    await page.keyboard.press("Enter");
    await type("Action items");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await type("call Bob");
    await page.keyboard.press("Enter");
    await type("send deck");
    const text = editor.locator(".bn-block-content").filter({ hasText: /\S/ });
    const all = ["Meeting notes", "Action items", "call Bob", "send deck"];
    await expect(text).toHaveText(all);

    await page.keyboard.press(`${MOD}+z`);
    await expect(text).toHaveText(all.slice(0, 3));
    await press(page, `${MOD}+z`, 4);
    await expect(text).toHaveCount(0);
    await press(page, `${MOD}+Shift+z`, 5);
    await expect(text).toHaveText(all);
  });

  test("a pasted image undoes and redoes as one block", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const editor = await newPage(page);
    await page.keyboard.type("b");
    await page.keyboard.press("Enter");
    await pastePng(editor);
    const image = editor.locator('[data-content-type="image"]');
    await expect(image.locator("img")).toHaveAttribute("src", /\/api\/v1\/files\//);

    await page.keyboard.press(`${MOD}+z`);
    await expect(image).toHaveCount(0);
    await press(page, `${MOD}+z`, 2);
    await expect(editor).not.toContainText("b");
    await press(page, `${MOD}+Shift+z`, 3);
    await expect(editor).toContainText("b");
    await expect(image.locator("img")).toHaveAttribute("src", /\/api\/v1\/files\//);
    expect(errors).toEqual([]);
  });

  async function pastedImage(page: Page): Promise<{ editor: Locator; image: Locator; errors: string[] }> {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const editor = await newPage(page);
    await page.keyboard.type("b");
    await page.keyboard.press("Enter");
    await pastePng(editor, BIG_PNG);
    const image = editor.locator('[data-content-type="image"]');
    await expect(image.locator("img")).toHaveAttribute("src", /\/api\/v1\/files\//);
    await image.locator("img").click();
    await expect(editor.locator(".ProseMirror-selectednode")).toHaveCount(1);
    return { editor, image, errors };
  }

  test("undo and redo after deleting a selected image do not throw", async ({ page }) => {
    const { image, errors } = await pastedImage(page);
    await page.keyboard.press("Backspace");
    await expect(image).toHaveCount(0);
    await page.keyboard.press(`${MOD}+z`);
    await expect(image.locator("img")).toHaveCount(1);
    await page.keyboard.press(`${MOD}+z`);
    await expect(image).toHaveCount(0);
    await press(page, `${MOD}+Shift+z`, 2);
    await expect(image).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("undo and redo past a selected image do not throw", async ({ page }) => {
    const { image, errors } = await pastedImage(page);
    await press(page, `${MOD}+z`, 2);
    await expect(image).toHaveCount(0);
    await press(page, `${MOD}+Shift+z`, 2);
    await expect(image.locator("img")).toHaveAttribute("src", /\/api\/v1\/files\//);
    expect(errors).toEqual([]);
  });

  test("a dropped image lands after the block under the pointer and undoes in one step", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const editor = await newPage(page);
    await page.keyboard.type("first");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second");
    await editor.locator(".bn-inline-content").first().evaluate((el, base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "shot.png", { type: "image/png" }));
      const box = el.closest('[data-node-type="blockContainer"]')!.getBoundingClientRect();
      const at = { clientX: box.left + 10, clientY: box.bottom - 2 };
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, ...at }));
    }, PNG);
    const image = editor.locator('[data-content-type="image"]');
    await expect(image.locator("img")).toHaveAttribute("src", /\/api\/v1\/files\//);
    const types = editor.locator(".bn-block-content");
    await expect(types.nth(1)).toHaveAttribute("data-content-type", "image");
    await expect(types.nth(0)).toHaveText("first");
    await page.keyboard.press(`${MOD}+z`);
    await expect(image).toHaveCount(0);
    await expect(editor).toContainText("second");
    expect(errors).toEqual([]);
  });

  test("a file pasted into a database does not add a block to the page", async ({ page }) => {
    const editor = await newPage(page);
    await page.keyboard.type("/inline");
    await page.getByRole("option", { name: /Database – inline/ }).click();
    const database = editor.locator(".database-view-block");
    await expect(database).toBeVisible();
    await database.locator("input").first().click();
    await pastePng(database.locator("input").first());
    await expect(editor.locator('[data-content-type="image"]')).toHaveCount(0);
  });

  test("an image pasted offline is refused with a toast", async ({ page, context }) => {
    const editor = await newPage(page);
    await page.keyboard.type("kept");
    const blocks = editor.locator(".bn-block-content");
    const before = await blocks.count();
    await context.setOffline(true);
    await pastePng(editor);
    await expect(page.getByText("You're offline — uploading needs a connection")).toBeVisible();
    await expect(blocks).toHaveCount(before);
    await context.setOffline(false);
    await page.reload();
    await expect(page.locator(".ProseMirror").first()).toContainText("kept");
    await expect(page.locator('.ProseMirror [data-content-type="image"]')).toHaveCount(0);
  });
});
