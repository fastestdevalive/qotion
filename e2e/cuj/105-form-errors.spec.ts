import { expect, test, type Page } from "@playwright/test";

function uniqueLocal(): string {
  return `cuj105-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

async function openSignIn(page: Page) {
  await page.goto("/sign-in");
  return {
    email: page.getByLabel("Email"),
    submit: page.getByRole("button", { name: "Sign in", exact: true }),
  };
}

test("test sign-in with an empty name succeeds", async ({ page }) => {
  const { email, submit } = await openSignIn(page);
  await email.fill(`${uniqueLocal()}@test.local`);
  await submit.click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
});

test("a non-test.local address gets an inline field message", async ({ page }) => {
  const { email, submit } = await openSignIn(page);
  await email.fill("someone@example.com");
  await submit.click();
  await expect(page.getByText("Use an @test.local address for test sign-in.")).toBeVisible();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription("Use an @test.local address for test sign-in.");
  await expect(email).toBeFocused();
  await expect(page.getByText("Invalid request")).toHaveCount(0);
});

test("a server VALIDATION_FAILED on create workspace is shown on the name field", async ({ page }) => {
  const { email, submit } = await openSignIn(page);
  await email.fill(`${uniqueLocal()}@test.local`);
  await submit.click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);

  await page.route("**/api/v1/workspaces", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 400,
          json: {
            error: {
              code: "VALIDATION_FAILED",
              message: "Invalid request",
              details: [{ in: "body", path: "/name" }],
              requestId: "e2e",
            },
          },
        })
      : route.fallback(),
  );
  await page.locator(".account-switcher__trigger").click();
  await page.getByRole("button", { name: "Create workspace", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create workspace" });
  const name = dialog.getByLabel("Workspace name");
  await name.fill("Rejected");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Check the name and try again.");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Invalid request")).toHaveCount(0);
});
