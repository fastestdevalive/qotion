import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { signIn } from "../helpers/auth.ts";
import { uniqueEmail } from "../helpers/ids.ts";

const WORKSPACE_NAME = "Acme";
const TEAM_NAME = "General";

function tag(): string {
  return uniqueEmail("priv").slice(0, -"@test.local".length);
}

async function openSettingsTab(page: Page, tab: string): Promise<void> {
  await page.getByRole("navigation", { name: "Sidebar" }).getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: tab, exact: true }).click();
}

/** Creates the shared workspace from the account switcher and returns its slug from the URL. */
async function createSharedWorkspace(page: Page, personalName: string, accountIndex: number): Promise<string> {
  await page.getByRole("button", { name: `${personalName}'s workspace` }).click();
  await page.getByRole("button", { name: "Create workspace", exact: true }).click();
  await page.getByLabel("Workspace name").fill(WORKSPACE_NAME);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("button", { name: new RegExp(WORKSPACE_NAME) })).toBeVisible();
  const slug = new URL(page.url()).pathname.split("/")[4] ?? "";
  expect(new URL(page.url()).pathname).toMatch(new RegExp(`^/u/${accountIndex}/w/${slug}$`));
  return slug;
}

/** Types a title into the open page and waits for its PATCH to land. */
async function titlePage(page: Page, pageId: string, title: string): Promise<void> {
  const saved = page.waitForResponse(
    (res) => res.request().method() === "PATCH" && res.url().includes(`/pages/${pageId}`) && res.ok(),
  );
  await page.getByLabel("Page title").fill(title);
  await saved;
}

async function createPageFromButton(page: Page, buttonName: string): Promise<string> {
  const before = page.url();
  await page.getByRole("button", { name: buttonName, exact: true }).click();
  await expect.poll(() => page.url()).not.toBe(before);
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  return new URL(page.url()).pathname.split("/").at(-1) ?? "";
}

/** Opens Settings → Members, creates a link-only invite that includes the team, and returns the link. */
async function createInviteLink(page: Page, teamName: string): Promise<string> {
  await openSettingsTab(page, "Members");
  await page.getByRole("button", { name: "Invite member" }).click();
  await page.getByRole("checkbox", { name: teamName }).check();
  await page.getByRole("button", { name: "Create invite" }).click();
  const link = page.getByTestId("invite-link");
  await expect(link).toHaveValue(/\/invite\/.+/);
  return link.inputValue();
}

/** Second browser context: follow the invite link, sign in, join, and keep the page open for assertions. */
async function joinFromInviteLink(
  browser: Browser,
  link: string,
  email: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(link);
  await expect(page).toHaveURL(/\/sign-in\?next=%2Finvite$/);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Invitee");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/invite$/);
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
  return { context, page };
}

test.describe("CUJ-14 Private pages", () => {
  test("Private section creates pages, top New page lands there, a teamspace page moves in, and another member never sees them", async ({
    page,
    context,
    browser,
  }) => {
    const ownerEmail = uniqueEmail("priv-owner");
    const owner = await signIn(context, { email: ownerEmail, name: "Owner" });
    await page.goto(`/u/${owner.accountIndex}/w/${owner.slug}`);
    await createSharedWorkspace(page, "Owner", owner.accountIndex);

    const sidebar = page.getByRole("navigation", { name: "Sidebar" });
    const privateSection = sidebar.getByTestId("private-section");
    await expect(privateSection).toBeVisible();
    await expect(privateSection).toContainText("Private");
    await expect(sidebar.locator(".sb-teamspaces-header")).toContainText("Teamspaces");

    // The Private section sits above the Teamspaces header and is not repeated among the teamspaces.
    const privateBox = await privateSection.boundingBox();
    const teamspacesBox = await sidebar.locator(".sb-teamspaces-header").boundingBox();
    if (privateBox === null || teamspacesBox === null) throw new Error("expected both sections to be laid out");
    expect(privateBox.y).toBeLessThan(teamspacesBox.y);
    await expect(sidebar.getByText("Private", { exact: true })).toHaveCount(1);

    // Click the Private header '+' and title the page; the row appears under Private.
    const firstTitle = `Private One ${tag()}`;
    await privateSection.locator(".sb-team").hover();
    const firstId = await createPageFromButton(page, "New page in Private");
    await titlePage(page, firstId, firstTitle);
    await expect(privateSection.locator(`.sb-page[data-page-id="${firstId}"]`)).toContainText(firstTitle);

    // The top "New page" button also lands in Private (Notion behaviour).
    const secondTitle = `Private Two ${tag()}`;
    const secondId = await createPageFromButton(page, "New page");
    await titlePage(page, secondId, secondTitle);
    await expect(privateSection.locator(`.sb-page[data-page-id="${secondId}"]`)).toContainText(secondTitle);

    // Create a page in the General teamspace, then move it into Private with the existing move flow.
    const teamSection = sidebar.locator(".sb-team-section", { hasText: TEAM_NAME });
    await teamSection.locator(".sb-team").hover();
    const teamTitle = `Team Page ${tag()}`;
    const teamPageId = await createPageFromButton(page, `New page in ${TEAM_NAME}`);
    await titlePage(page, teamPageId, teamTitle);
    await expect(teamSection.locator(`.sb-page[data-page-id="${teamPageId}"]`)).toContainText(teamTitle);

    const teamRow = sidebar.locator(`[data-page-id="${teamPageId}"]`);
    await teamRow.hover();
    await teamRow.getByRole("button", { name: `Actions for ${teamTitle}` }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    await page.getByRole("menu", { name: "Move to" }).getByRole("menuitem", { name: "Private", exact: true }).click();
    await expect(privateSection.locator(`.sb-page[data-page-id="${teamPageId}"]`)).toContainText(teamTitle);

    // A second account joins the same shared workspace but never sees the owner's private pages.
    const link = await createInviteLink(page, TEAM_NAME);
    const invitee = await joinFromInviteLink(browser, link, uniqueEmail("priv-invitee"));
    try {
      const inviteeSidebar = invitee.page.getByRole("navigation", { name: "Sidebar" });
      await expect(inviteeSidebar.locator(".sb-team-section", { hasText: TEAM_NAME })).toBeVisible();
      await expect(inviteeSidebar.getByTestId("private-section")).toBeVisible();
      await expect(inviteeSidebar.getByText(firstTitle)).toHaveCount(0);
      await expect(inviteeSidebar.getByText(secondTitle)).toHaveCount(0);
      await expect(inviteeSidebar.getByText(teamTitle)).toHaveCount(0);
      await expect(inviteeSidebar.getByTestId("private-section").locator(".sb-page")).toHaveCount(0);
    } finally {
      await invitee.context.close();
    }
  });
});
