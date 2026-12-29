import { expect, test } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

test.describe("CUJ-13 teamspaces UX", () => {
  test("creates a teamspace from the Teamspaces header '+', adds a page in it, and top New page works directly", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(uniqueEmail("cuj13"));
    await page.getByLabel("Name").fill("Teamspace Tester");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);

    // Top 'New page' button works directly without creating a team first.
    await page.getByRole("button", { name: "New page", exact: true }).click();
    await expect(page).toHaveURL(/\/p\/[^/]+$/);
    const firstUrl = page.url();

    // Hover the Teamspaces header and click '+' ('New team').
    const header = page.locator(".sb-teamspaces-header");
    await expect(header).toContainText("Teamspaces");
    await header.hover();
    const newTeamBtn = page.getByRole("button", { name: "New team", exact: true });
    await expect(newTeamBtn).toBeVisible();
    await newTeamBtn.click();

    // Fill the inline popover and create teamspace "Design".
    const teamName = "Design";
    await page.getByLabel("Name").fill(teamName);
    await page.getByLabel("Visibility").selectOption("closed");
    const createdTeam = page.waitForResponse(
      (res) => res.request().method() === "POST" && /\/api\/v1\/workspaces\/[^/]+\/teams$/.test(new URL(res.url()).pathname) && res.ok(),
    );
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await createdTeam;

    // Assert the new teamspace appears in the sidebar and its pages area is rendered.
    const teamSection = page.locator(".sb-team-section", { hasText: teamName });
    await expect(teamSection).toBeVisible();
    await expect(teamSection.locator(".sb-children")).toBeAttached();

    // Hover the team row and click '+' ('New page in Design'), then assert URL and page row.
    await teamSection.locator(".sb-team").hover();
    const newPageInTeamBtn = page.getByRole("button", { name: `New page in ${teamName}`, exact: true });
    await expect(newPageInTeamBtn).toBeVisible();
    await newPageInTeamBtn.click();

    await expect.poll(() => page.url()).not.toBe(firstUrl);
    await expect(page).toHaveURL(/\/p\/[^/]+$/);
    const newPageId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    const createdRow = teamSection.locator(`.sb-children a[href$="/p/${newPageId}"]`);
    await expect(createdRow).toBeVisible();
  });
});
