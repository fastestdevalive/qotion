import { expect, test } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

test("CUJ-36: an empty @ lists members, and the mention keeps its name after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(uniqueEmail("cuj36"));
  await page.getByLabel("Name").fill("VO editor");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
  await page.getByRole("button", { name: "New page", exact: true }).first().click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.getByLabel("Page title")).toBeFocused();
  await page.locator(".ProseMirror[contenteditable=true] .bn-inline-content").first().click();

  await page.keyboard.type("hi @", { delay: 20 });
  await page.getByRole("option", { name: "VO editor" }).getByRole("button").click();
  const mention = page.locator(".ProseMirror .mention");
  await expect(mention).toHaveText("@VO editor");
  await page.keyboard.type("done", { delay: 20 });

  // The editor syncs over its socket; reload until the server copy holds the text.
  await expect(async () => {
    await page.reload();
    await expect(page.locator(".ProseMirror").first()).toContainText("done", { timeout: 3000 });
  }).toPass();
  await expect(mention).toHaveText("@VO editor");
});
