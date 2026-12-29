// Core CUJ 6: emailed invite (real SMTP to Mailpit), accept, role change, closed teamspace, removal cutting off live
// access, personal workspace refusing invites. Link-only invite is covered by e2e/cuj/06-team-invite.
import { expect as baseExpect, test } from "@playwright/test";
import type { APIResponse, Browser, BrowserContext, Page, WebSocket } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

const expect = baseExpect.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 300_000 });

const MAILPIT = process.env["MAILPIT_URL"] ?? "http://localhost:8026";
const OPEN_TEAM = "Openers";
const CLOSED_TEAM = "Vault";

interface Person {
  context: BrowserContext;
  page: Page;
  email: string;
  name: string;
}

async function newPerson(browser: Browser, tag: string, name: string): Promise<Person> {
  const context = await browser.newContext();
  return { context, page: await context.newPage(), email: uniqueEmail(tag), name };
}

async function submitSignIn(page: Page, email: string, name: string): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function signInUi(p: Person): Promise<void> {
  await p.page.goto("/sign-in");
  await submitSignIn(p.page, p.email, p.name);
  await expect(p.page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
}

async function openTab(page: Page, base: string, tab: "members" | "teams"): Promise<void> {
  await page.goto(`${base}/settings/${tab}`);
  await expect(page.getByRole("heading", { name: tab === "members" ? "Members" : "Teamspaces", level: 1 })).toBeVisible();
}

async function createWorkspace(p: Person, name: string): Promise<string> {
  await p.page.locator(".account-switcher__trigger").click();
  await p.page.getByRole("button", { name: "Create workspace", exact: true }).click();
  await p.page.getByLabel("Workspace name").fill(name);
  await p.page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(p.page.locator(".account-switcher__trigger")).toContainText(name);
  return new URL(p.page.url()).pathname.split("/").slice(0, 5).join("/");
}

async function createTeam(page: Page, base: string, { name, visibility }: { name: string; visibility: "open" | "closed" }): Promise<void> {
  await openTab(page, base, "teams");
  await page.getByRole("button", { name: "New teamspace" }).click();
  const dialog = page.locator(".team-dialog__card");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Visibility").selectOption(visibility);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator(".team-dialog__card")).toHaveCount(0);
  await page.goto(base);
  await expect(page.locator(".sb-team-section", { hasText: name })).toBeVisible();
}

async function createTeamPage(page: Page, team: string, { title, body }: { title: string; body: string }): Promise<string> {
  const before = page.url();
  await page.locator(".sb-team-section", { hasText: team }).locator(".sb-team").hover();
  await page.getByRole("button", { name: `New page in ${team}` }).click();
  await expect.poll(() => page.url()).not.toBe(before);
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/pages/") && r.ok());
  await page.getByLabel("Page title").fill(title);
  await saved;
  const editor = page.locator(".page-body [contenteditable]").first();
  await editor.click();
  await page.keyboard.type(body);
  await expect(editor).toContainText(body);
  return new URL(page.url()).pathname.split("/").at(-1) ?? "";
}

interface Mail {
  subject: string;
  text: string;
}

/** Waits for the message addressed to `to` (a unique address per test). */
async function mailTo(page: Page, to: string): Promise<Mail> {
  let id = "";
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
        const body = (await res.json()) as { messages: { ID: string }[] };
        id = body.messages[0]?.ID ?? "";
        return id;
      },
      { timeout: 60_000, message: `no invite email for ${to}` },
    )
    .not.toBe("");
  const res = await page.request.get(`${MAILPIT}/api/v1/message/${id}`);
  const message = (await res.json()) as { Subject: string; Text: string };
  return { subject: message.Subject, text: message.Text };
}

/** Invites by email through the dialog and returns the link found in the delivered email. */
async function inviteByEmail(owner: Person, base: string, { workspace, email }: { workspace: string; email: string }): Promise<string> {
  await openTab(owner.page, base, "members");
  await owner.page.getByRole("button", { name: "Invite member" }).click();
  const dialog = owner.page.getByRole("dialog");
  await dialog.getByLabel("Email (optional)").fill(email);
  await expect(dialog.getByLabel(OPEN_TEAM)).toBeChecked();
  await expect(dialog.getByLabel(CLOSED_TEAM)).not.toBeChecked();
  await dialog.getByRole("button", { name: "Create invite" }).click();
  await expect(owner.page.getByTestId("invite-link")).toHaveValue(/\/invite\/.+/);
  await owner.page.getByRole("button", { name: "Done" }).click();
  const mail = await mailTo(owner.page, email);
  expect(mail.subject).toBe(`${owner.name} invited you to ${workspace} on Qotion`);
  const link = /https?:\/\/[^\s\]<>()]+\/invite\/[A-Za-z0-9_-]+/.exec(mail.text)?.[0];
  expect(link, mail.text).toBeTruthy();
  expect(new URL(link ?? "").origin).toBe(new URL(owner.page.url()).origin);
  return link ?? "";
}

async function joinByLink(p: Person, link: string): Promise<void> {
  await p.page.goto(link);
  await expect(p.page).toHaveURL(/\/sign-in\?next=%2Finvite$/);
  await submitSignIn(p.page, p.email, p.name);
  await expect(p.page).toHaveURL(/\/invite$/);
  await p.page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(p.page).toHaveURL(/\/u\/0\/w\/[^/]+$/);
}

async function authHeaders(p: Person): Promise<Record<string, string>> {
  const res = await p.context.request.get("/api/v1/accounts");
  const body = (await res.json()) as { accounts: { index: number; userId: string }[] };
  const me = body.accounts[0];
  return { "X-TN-Account": String(me?.index), "X-TN-User": me?.userId ?? "", Origin: new URL(p.page.url()).origin };
}

async function workspaceId(p: Person, base: string): Promise<string> {
  const res = await p.context.request.get("/api/v1/workspaces", { headers: await authHeaders(p) });
  const body = (await res.json()) as { workspaces: { id: string; slug: string }[] };
  return body.workspaces.find((w) => w.slug === base.split("/")[4])?.id ?? "";
}

async function apiGet(p: Person, path: string): Promise<APIResponse> {
  return await p.context.request.get(path, { headers: await authHeaders(p) });
}

async function memberOf(owner: Person, base: string, { name, email }: { name: string; email: string }): Promise<{ owner: Person; member: Person; link: string }> {
  const member = await newPerson(owner.context.browser() as Browser, email, name);
  const link = await inviteByEmail(owner, base, { workspace: "Access Co", email: member.email });
  await joinByLink(member, link);
  return { owner, member, link };
}

async function setUp(browser: Browser, tag: string): Promise<{ owner: Person; base: string }> {
  const owner = await newPerson(browser, `${tag}-owner`, "Olive");
  await signInUi(owner);
  const base = await createWorkspace(owner, "Access Co");
  await createTeam(owner.page, base, { name: OPEN_TEAM, visibility: "open" });
  await createTeam(owner.page, base, { name: CLOSED_TEAM, visibility: "closed" });
  return { owner, base };
}

test("email invite is delivered and accepted; closed teamspace stays hidden until approved; role change applies", async ({ browser }) => {
  const stamp = Date.now();
  const { owner, base } = await setUp(browser, "core06a");
  const openTitle = `open-doc-${stamp}`;
  const vaultTitle = `vault-doc-${stamp}`;
  await createTeamPage(owner.page, OPEN_TEAM, { title: openTitle, body: "open body" });
  const vaultId = await createTeamPage(owner.page, CLOSED_TEAM, { title: vaultTitle, body: `vaultbody${stamp}` });

  const { member, link } = await memberOf(owner, base, { name: "Mina", email: "core06a-member" });
  const side = member.page.getByRole("navigation", { name: "Sidebar" });
  const ws = await workspaceId(member, base);

  await test.step("invitee sees the open teamspace and nothing of the closed one", async () => {
    await expect(side.getByText(openTitle)).toBeVisible();
    await expect(side.getByText(vaultTitle)).toHaveCount(0);
    const tree = await apiGet(member, `/api/v1/workspaces/${ws}/pages/tree`);
    expect(await tree.text()).not.toContain(vaultTitle);
    const search = await apiGet(member, `/api/v1/workspaces/${ws}/search?q=vaultbody${stamp}`);
    expect(search.ok()).toBe(true);
    expect(await search.text()).not.toContain(vaultId);
    expect([403, 404]).toContain((await apiGet(member, `/api/v1/workspaces/${ws}/pages/${vaultId}`)).status());
    await member.page.goto(`${base}/p/${vaultId}`);
    await expect(member.page.getByRole("heading", { name: /not found/i })).toBeVisible();
    await expect(member.page.getByText(`vaultbody${stamp}`)).toHaveCount(0);
  });

  await test.step("the used link cannot be used by someone else", async () => {
    const stranger = await newPerson(browser, "core06a-stranger", "Stan");
    await signInUi(stranger);
    await stranger.page.goto(link);
    await expect(stranger.page.getByRole("alert")).toContainText(/already used|invalid|invite is for/);
    await expect(stranger.page.getByRole("button", { name: "Join", exact: true })).toHaveCount(0);
    await stranger.context.close();
  });

  await test.step("request to join the closed teamspace, owner approves", async () => {
    await openTab(member.page, base, "teams");
    const row = member.page.locator(".team-row", { hasText: CLOSED_TEAM });
    await row.getByRole("button", { name: "Request to join" }).click();
    await expect(row.getByRole("button", { name: "Requested" })).toBeVisible();
    await openTab(owner.page, base, "teams");
    await owner.page.locator(".team-row__main", { hasText: CLOSED_TEAM }).click();
    await owner.page.getByRole("button", { name: "Approve" }).click();
    await expect(owner.page.getByText("No pending join requests.")).toBeVisible();
    await member.page.goto(base);
    await expect(side.getByText(vaultTitle)).toBeVisible();
  });

  await test.step("removing from the closed teamspace cuts off the open page", async () => {
    await side.getByText(vaultTitle).click();
    await expect(member.page.getByText(`vaultbody${stamp}`)).toBeVisible();
    await owner.page.locator(".team-members__row", { hasText: "Mina" }).getByRole("button", { name: "Remove" }).click();
    await expect(owner.page.locator(".team-members__row", { hasText: "Mina" })).toHaveCount(0);
    await expect(member.page.getByText(`vaultbody${stamp}`)).toHaveCount(0);
    await expect(side.getByText(vaultTitle)).toHaveCount(0);
    expect([403, 404]).toContain((await apiGet(member, `/api/v1/workspaces/${ws}/pages/${vaultId}`)).status());
  });

  await test.step("role change to admin and back", async () => {
    const invite = async (): Promise<number> =>
      (await member.context.request.post(`/api/v1/workspaces/${ws}/invitations`, {
        headers: await authHeaders(member),
        data: { email: uniqueEmail("core06a-x"), role: "member", mode: "strict" },
      })).status();
    expect(await invite()).toBe(403);
    await openTab(member.page, base, "members");
    await expect(member.page.getByRole("button", { name: "Invite member" })).toHaveCount(0);
    await openTab(owner.page, base, "members");
    await owner.page.getByLabel("Role for Mina").selectOption("admin");
    await expect.poll(invite).toBeLessThan(300);
    await member.page.reload();
    await expect(member.page.getByRole("button", { name: "Invite member" })).toBeVisible();
    await owner.page.getByLabel("Role for Mina").selectOption("member");
    await expect.poll(invite).toBe(403);
    await member.page.reload();
    await expect(member.page.getByRole("heading", { name: "Members" })).toBeVisible();
    await expect(member.page.getByRole("button", { name: "Invite member" })).toHaveCount(0);
  });

  await owner.context.close();
  await member.context.close();
});

test("removing a member cuts off open tabs, /ws, the API and the local copy without a reload", async ({ browser }) => {
  const stamp = Date.now();
  const { owner, base } = await setUp(browser, "core06b");
  const title = `shared-doc-${stamp}`;
  const pageId = await createTeamPage(owner.page, OPEN_TEAM, { title, body: `before-${stamp}` });
  const ownerDoc = owner.page.url();
  const { member } = await memberOf(owner, base, { name: "Rene", email: "core06b-member" });
  const ws = await workspaceId(member, base);

  // Leave the app first: a socket of the previous document would never report its close.
  await member.page.goto("about:blank");
  const sockets: WebSocket[] = [];
  // The app's own sockets only: a dev server adds a hot-reload socket on another port.
  const appHost = new URL(base, owner.page.url()).host;
  member.page.on("websocket", (s) => {
    if (new URL(s.url()).host === appHost) sockets.push(s);
  });
  await member.page.goto(`${base}/p/${pageId}`);
  await expect(member.page.getByText(`before-${stamp}`)).toBeVisible();
  const second = await member.context.newPage();
  await second.goto(base);
  await expect(second.getByRole("navigation", { name: "Sidebar" }).getByText(title)).toBeVisible();
  const headers = await authHeaders(member);
  const localDocs = async (): Promise<string[]> =>
    await second.evaluate(async (id) => (await indexedDB.databases()).map((d) => d.name ?? "").filter((n) => n.endsWith(id)), pageId);
  await expect.poll(localDocs).not.toEqual([]);
  expect(sockets.filter((s) => !s.isClosed()).length).toBeGreaterThan(0);
  const before = [...sockets];

  await openTab(owner.page, base, "members");
  await owner.page.getByRole("button", { name: "Remove Rene" }).click();
  // A confirm dialog may or may not precede the removal; accept it when it is shown.
  const confirm = owner.page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true });
  const gone = owner.page.getByRole("button", { name: "Remove Rene" });
  await expect.poll(async () => (await confirm.count()) > 0 || (await gone.count()) === 0).toBe(true);
  if ((await confirm.count()) > 0) await confirm.click();
  await expect(owner.page.getByRole("button", { name: "Remove Rene" })).toHaveCount(0);

  await owner.page.goto(ownerDoc);
  const editor = owner.page.locator(".page-body [contenteditable]").first();
  await expect(editor).toContainText(`before-${stamp}`);
  await editor.click();
  await owner.page.keyboard.press("End");
  await owner.page.keyboard.type(` after-removal-${stamp}`);

  await test.step("open tabs drop the content live", async () => {
    await expect(member.page.getByText(`before-${stamp}`)).toHaveCount(0);
    await expect(member.page.getByText(`after-removal-${stamp}`)).toHaveCount(0);
    await expect.soft(second.getByText(title), "second tab still lists the page after removal").toHaveCount(0, { timeout: 45_000 });
  });
  await test.step("the sockets open at removal are closed", async () => {
    await expect.poll(() => before.filter((s) => !s.isClosed()).map((s) => s.url())).toEqual([]);
  });
  await test.step("API refuses", async () => {
    for (const path of [`/api/v1/workspaces/${ws}`, `/api/v1/workspaces/${ws}/pages/${pageId}`, `/api/v1/workspaces/${ws}/pages/tree`]) {
      const res = await member.context.request.get(path, { headers });
      expect([403, 404], `${path} -> ${res.status()}`).toContain(res.status());
    }
  });
  await test.step("the local copy of the page is wiped", async () => {
    await expect.poll(localDocs).toEqual([]);
  });
  await test.step("reload shows no content and the personal workspace still works", async () => {
    await member.page.goto(`${base}/p/${pageId}`);
    await expect(member.page.getByRole("heading", { name: "Workspace not found" })).toBeVisible();
    await member.page.getByRole("link", { name: "Go home" }).click();
    await expect(member.page.locator(".account-switcher__trigger")).toContainText("Rene's workspace");
  });

  await owner.context.close();
  await member.context.close();
});

test("a personal workspace offers no invite and the API refuses one", async ({ browser }) => {
  const p = await newPerson(browser, "core06c", "Petra");
  await signInUi(p);
  const base = new URL(p.page.url()).pathname;
  await openTab(p.page, base, "members");
  await expect(p.page.getByRole("listitem").filter({ hasText: "Petra (you)" })).toBeVisible();
  await expect(p.page.getByRole("button", { name: "Invite member" })).toHaveCount(0);
  const ws = await workspaceId(p, base);
  const res = await p.context.request.post(`/api/v1/workspaces/${ws}/invitations`, {
    headers: await authHeaders(p),
    data: { email: uniqueEmail("core06c-x"), role: "member", mode: "strict" },
  });
  expect(res.status(), await res.text()).toBeGreaterThanOrEqual(400);
  expect(res.status()).toBeLessThan(500);
  await p.context.close();
});

test("the teamspace row menu opens the Teamspaces settings, where access is managed", async ({ browser }) => {
  const p = await newPerson(browser, "core06d", "Tess");
  await signInUi(p);
  const base = await createWorkspace(p, "Menu Co");
  await createTeam(p.page, base, { name: OPEN_TEAM, visibility: "open" });
  await p.page.locator(".sb-team-section", { hasText: OPEN_TEAM }).locator(".sb-team").hover();
  await p.page.getByRole("button", { name: `Actions for ${OPEN_TEAM}` }).click();
  await p.page.getByRole("menuitem", { name: "Teamspace settings" }).click();
  await expect(p.page.getByRole("heading", { name: "Teamspaces", level: 1 })).toBeVisible();
  await p.context.close();
});
