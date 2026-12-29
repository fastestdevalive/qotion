import { expect as baseExpect, test } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

const expect = baseExpect.configure({ timeout: 20_000 });

test("restores the last-opened workspace on / and after sign-in", async ({ page, browser }) => {
  const email = uniqueEmail("last-ws");
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);

  // Create and switch to a second workspace via the switcher.
  await page.locator(".account-switcher__trigger").click();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByLabel("Workspace name").fill("Acme Team");
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/api/v1/me/last-workspace") && r.ok(),
  );
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/acme-team/);
  await saved;

  const sharedPath = new URL(page.url()).pathname;

  // Visiting `/` lands back in the last-opened workspace.
  await page.goto("/");
  await expect(page).toHaveURL(new RegExp(`${sharedPath}$`));

  // Signing in from a fresh browser context (no localStorage) also lands in the last-opened workspace.
  const secondContext = await browser.newContext();
  try {
    const secondPage = await secondContext.newPage();
    await secondPage.goto("/sign-in");
    await secondPage.getByLabel("Email").fill(email);
    await secondPage.getByLabel("Name").fill("Ada");
    await secondPage.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(secondPage).toHaveURL(new RegExp(`${sharedPath}$`));
  } finally {
    await secondContext.close();
  }
});
