import { expect, test } from "@playwright/test";

function uniqueEmail(tag: string): string {
  return `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.local`;
}

for (const scheme of ["light", "dark"] as const) {
  test(`sign-in page renders in ${scheme} without horizontal scroll`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [width, height] of [
      [1280, 800],
      [320, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/sign-in");
      await expect(page.getByRole("heading", { name: "Sign in to your workspace" })).toBeVisible();
      await expect(page.getByText("Qotion", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`sign-in-${scheme}-${width}.png`) });
    }
  });
}

test("invalid input shows inline errors, then test sign-in works", async ({ page }, testInfo) => {
  await page.goto("/sign-in");
  const email = page.getByLabel("Email");
  const name = page.getByLabel("Name");
  const submit = page.getByRole("button", { name: "Sign in", exact: true });

  await email.fill("not-an-email");
  await submit.click();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("sign-in-errors.png") });

  await email.fill(uniqueEmail("cuj43"));
  await expect(page.getByText("Enter a valid email address.")).toBeHidden();
  await name.fill("Sign In Tester");
  await submit.click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
});
