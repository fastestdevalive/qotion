import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { signIn } from "../helpers/auth.ts";
import { uniqueEmail } from "../helpers/ids.ts";

const WORKSPACE_NAME = "Acme";
const TEAM_NAME = "Marketing";
const PAGE_TITLE = "Q3 campaign";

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
  const slug = new URL(page.url()).pathname.split("/")[4];
  expect(new URL(page.url()).pathname).toMatch(new RegExp(`^/u/${accountIndex}/w/${slug}$`));
  return slug ?? "";
}

/**
 * Creates an open teamspace in Settings → Teamspaces, then reloads: the sidebar tree (which lists
 * teamspaces) is only loaded with the page, so a live refresh is not relied on here.
 */
async function createOpenTeam(page: Page): Promise<void> {
  await openSettingsTab(page, "Teamspaces");
  await expect(page.getByRole("heading", { name: "Teamspaces", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New teamspace" }).click();
  await page.getByLabel("Name").fill(TEAM_NAME);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  // Settings is a dialog itself; only the new-teamspace card has to close.
  await expect(page.locator(".team-dialog__card")).toHaveCount(0);
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: `New page in ${TEAM_NAME}` })).toBeVisible();
}

/** Creates a page in the teamspace, sets its title, and waits for the title save to land. */
async function createTeamPage(page: Page, accountIndex: number, slug: string): Promise<void> {
  await page.getByRole("button", { name: `New page in ${TEAM_NAME}` }).click();
  await expect(page).toHaveURL(new RegExp(`/u/${accountIndex}/w/${slug}/p/.+`));
  const pageId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  expect(pageId).toBeTruthy();
  const titleSaved = page.waitForResponse(
    (res) => res.request().method() === "PATCH" && res.url().includes(`/pages/${pageId}`) && res.ok(),
  );
  await page.getByLabel("Page title").fill(PAGE_TITLE);
  await titleSaved;
}

/** Opens Settings → Members, creates a link-only invite that includes the teamspace, and returns the link. */
async function createInviteLink(page: Page): Promise<string> {
  await openSettingsTab(page, "Members");
  await page.getByRole("button", { name: "Invite member" }).click();
  await page.getByRole("checkbox", { name: TEAM_NAME }).check();
  await page.getByRole("button", { name: "Create invite" }).click();
  const link = page.getByTestId("invite-link");
  await expect(link).toHaveValue(/\/invite\/.+/);
  return await link.inputValue();
}

/** Second browser context: follow the invite link, sign in through the test form, then join. */
async function joinFromInviteLink(browser: Browser, link: string, email: string): Promise<void> {
  const context: BrowserContext = await browser.newContext();
  try {
    const page = await context.newPage();
    const token = new URL(link).pathname.split("/").at(-1) ?? "";
    await page.goto(link);

    // Signed out: the token is stashed in sessionStorage and the app redirects to sign-in with next=/invite.
    await expect(page).toHaveURL(/\/sign-in\?next=%2Finvite$/);
    expect(page.url()).not.toContain(token);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Name").fill("Invitee");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect(page).toHaveURL(/\/invite$/);
    await page.getByRole("button", { name: "Join", exact: true }).click();
    await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);

    const sidebar = page.getByRole("navigation", { name: "Sidebar" });
    await expect(sidebar.getByText(TEAM_NAME)).toBeVisible();
    await expect(sidebar.getByText(PAGE_TITLE)).toBeVisible();
  } finally {
    await context.close();
  }
}

test.describe("CUJ-6 shared workspace, invite link, second account", () => {
  test("owner creates a shared workspace and team invite; invitee joins; second account switches workspaces", async ({
    page,
    context,
    browser,
  }) => {
    const ownerEmail = uniqueEmail("cuj06-a");
    const owner = await signIn(context, { email: ownerEmail, name: "A" });

    await page.goto(`/u/${owner.accountIndex}/w/${owner.slug}`);
    const slug = await createSharedWorkspace(page, "A", owner.accountIndex);
    await createOpenTeam(page);
    await createTeamPage(page, owner.accountIndex, slug);
    const link = await createInviteLink(page);

    const inviteeEmail = uniqueEmail("cuj06-b");
    await joinFromInviteLink(browser, link, inviteeEmail);

    const secondEmail = uniqueEmail("cuj06-c");
    const second = await signIn(context, { email: secondEmail, name: "C" });
    expect(second.accountIndex).toBe(1);
    await page.goto(`/u/${second.accountIndex}/w/${second.slug}`);
    await page.getByRole("button", { name: /C's workspace/ }).click();
    await expect(page.getByRole("group", { name: ownerEmail })).toBeVisible();
    await expect(page.getByRole("group", { name: secondEmail })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto(`/u/${owner.accountIndex}/w/${slug}`);
    await expect(page.getByRole("button", { name: new RegExp(WORKSPACE_NAME) })).toBeVisible();
    await page.goto(`/u/${second.accountIndex}/w/${second.slug}`);
    await expect(page.getByRole("button", { name: /C's workspace/ })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(WORKSPACE_NAME) })).toHaveCount(0);
  });
});
