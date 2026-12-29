// Editor edge cases: pasted plain text stays literal, Tab never leaves the editor, Enter in a table cell does not
// select (and overwrite) the next one, an SVG pastes as a file, and two people typing at one spot stay readable.
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { signIn } from "../helpers/auth.ts";
import { uniqueEmail } from "../helpers/ids.ts";
import { seedMember } from "../helpers/seed.ts";

const BODY = ".page-body .bn-editor";

async function signInAs(page: Page, email: string, name: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
}

async function newPage(page: Page): Promise<Locator> {
  await signInAs(page, uniqueEmail("cuj201"), "Edge Tester");
  await page.getByRole("button", { name: "New page", exact: true }).first().click();
  await expect(page.getByLabel("Page title")).toBeFocused();
  const editor = page.locator(BODY);
  await editor.locator(".bn-inline-content").first().click();
  return editor;
}

async function paste(page: Page, data: Record<string, string>): Promise<void> {
  await page.locator(BODY).evaluate((el, entries) => {
    const clipboardData = new DataTransfer();
    for (const [type, value] of Object.entries(entries)) clipboardData.setData(type, value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, data);
}

test.describe("CUJ-201 editor edges", () => {
  test("pasted plain text keeps angle brackets, underscores, asterisks and years", async ({ page }) => {
    const editor = await newPage(page);
    const lines = [
      "Use List<String> here",
      "<div>kept?</div>",
      "__init__ and src/*.ts, lib/*.ts",
      "1999. A great year",
    ];
    await paste(page, { "text/plain": lines.join("\n") });
    await expect(editor.locator('[data-content-type="paragraph"]').filter({ hasText: /\S/ })).toHaveText(lines);

    await page.keyboard.press("Enter");
    await paste(page, { "text/plain": "## List<T> head\n\n- __main__ **bold**" });
    await expect(editor.locator('[data-content-type="heading"]')).toHaveText("List<T> head");
    await expect(editor.locator('[data-content-type="bulletListItem"]')).toHaveText("__main__ bold");
    await expect(editor.locator('[data-content-type="bulletListItem"] strong')).toHaveText("bold");
  });

  test("Tab and Shift+Tab keep the caret in the editor", async ({ page }) => {
    const editor = await newPage(page);
    await page.keyboard.type("abc");
    await page.keyboard.press("Tab");
    await page.keyboard.type("def");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.type("ghi");
    await expect(editor).toContainText("abcdefghi");
    await page.keyboard.press("Enter");
    await page.keyboard.type("- a");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.type("b");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.type("c");
    await expect(editor).toContainText("bc");
  });

  test("Enter in a table cell moves down without selecting the cell", async ({ page }) => {
    const editor = await newPage(page);
    await page.keyboard.type("/table", { delay: 60 });
    await expect(page.locator(".bn-suggestion-menu")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(editor.locator("table")).toBeVisible();
    for (const [index, value] of ["a1", "b1", "c1", "a2"].entries()) {
      if (index > 0) await page.keyboard.press("Tab");
      await page.keyboard.type(value);
    }
    await editor.getByText("a1", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Z");
    await expect(editor.locator("tr").nth(1).locator("td, th").first()).toHaveText("a2Z");
  });

  test("a pasted SVG becomes a file block", async ({ page }) => {
    const editor = await newPage(page);
    await editor.evaluate((el) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await expect(editor.locator('[data-content-type="file"]')).toContainText("x.svg");
    await expect(editor.locator('[data-content-type="image"]')).toHaveCount(0);
  });

  test("two people typing at the same spot do not interleave", async ({ page, context: first, browser }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const owner = await signIn(first, { email: uniqueEmail("cuj201a"), name: "First" });
    const origin = new URL(process.env["BASE_URL"] ?? "http://localhost:4319/").origin;
    const headers = {
      Origin: origin,
      "X-TN-Account": String(owner.accountIndex),
      "X-TN-User": owner.userId,
      "X-TN-Mutation-Id": randomUUID(),
    };
    const created = await first.request.post("/api/v1/workspaces", { headers, data: { name: `Edge ${randomUUID().slice(0, 8)}` } });
    const { workspace } = (await created.json()) as { workspace: { slug: string } };
    const email = uniqueEmail("cuj201b");
    await seedMember(first.request, { workspaceSlug: workspace.slug, email, name: "Second", role: "member" });
    await page.goto(`/u/${owner.accountIndex}/w/${workspace.slug}`);
    await page.getByRole("button", { name: "New page in General", exact: true }).click();
    await expect(page).toHaveURL(/\/p\/[^/]+$/);
    await expect(page.getByLabel("Page title")).toBeFocused();
    const editor = page.locator(BODY);
    await editor.locator(".bn-inline-content").first().click();
    await page.keyboard.type("start ");
    const context = await browser.newContext();
    const other = await context.newPage();
    await signInAs(other, email, "Second");
    await other.goto(page.url());
    await other.locator(BODY).getByText("start").click();
    await other.keyboard.press("End");
    await expect(other.locator(BODY)).toContainText("start");

    await Promise.all([
      page.keyboard.type("alice writes here", { delay: 60 }),
      other.keyboard.type("bob is also here", { delay: 60 }),
    ]);
    await expect(editor).toContainText("alice writes here");
    await expect(editor).toContainText("bob is also here");
    await context.close();
  });
});
