import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { signIn } from "../helpers/auth.ts";
import { uniqueEmail } from "../helpers/ids.ts";
import { openDrawer, pixel7 } from "../helpers/mobile.ts";

test.describe("CUJ-14 sidebar tree nesting", () => {
  test("expanding a page with siblings never nests itself or siblings under it", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(uniqueEmail("cuj14"));
    await page.getByLabel("Name").fill("Tree Tester");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);

    const teamSection = page.locator(".sb-team-section", { hasText: "General" });
    await teamSection.locator(".sb-team").hover();

    // Create two sibling pages: Alpha and Beta.
    await page.getByRole("button", { name: "New page in General", exact: true }).click();
    await expect(page).toHaveURL(/\/p\/[^/]+$/);
    const alphaId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    const alphaSaved = page.waitForResponse(
      (res) => res.request().method() === "PATCH" && res.url().includes(`/pages/${alphaId}`) && res.ok(),
    );
    await page.getByLabel("Page title").fill("Alpha");
    await alphaSaved;

    await teamSection.locator(".sb-team").hover();
    const beforeSecond = page.url();
    await page.getByRole("button", { name: "New page in General", exact: true }).click();
    await expect.poll(() => page.url()).not.toBe(beforeSecond);
    await expect(page).toHaveURL(/\/p\/[^/]+$/);
    const betaId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    const betaSaved = page.waitForResponse(
      (res) => res.request().method() === "PATCH" && res.url().includes(`/pages/${betaId}`) && res.ok(),
    );
    await page.getByLabel("Page title").fill("Beta");
    await betaSaved;

    // Neither Alpha nor Beta has children yet: no chevron, on hover either, and the icon stays put.
    for (const id of [alphaId, betaId]) {
      const row = teamSection.locator(`.sb-page[data-page-id="${id}"]`);
      const atRest = (await row.locator(".sb-emoji").boundingBox())!.x;
      await row.hover();
      await expect(row.getByRole("button", { name: /^(Expand|Collapse) / })).toHaveCount(0);
      await expect(row.locator(".sb-emoji")).toBeVisible();
      expect((await row.locator(".sb-emoji").boundingBox())!.x).toBe(atRest);
    }

    // Drag Beta onto Alpha to nest Beta under Alpha (center zone = inside), then expand Alpha.
    const alphaRow = teamSection.locator(`.sb-page[data-page-id="${alphaId}"]`);
    const betaRow = teamSection.locator(`.sb-page[data-page-id="${betaId}"]`);
    const moved = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().includes(`/pages/${betaId}/move`) && res.ok(),
    );
    await betaRow.dragTo(alphaRow);
    await moved;

    const expandAlpha = page.getByRole("button", { name: "Expand Alpha", exact: true });
    await expect(expandAlpha).toBeEnabled();
    await expandAlpha.click();
    // The parent got a chevron, its leaf child did not, and sibling-level icons line up with it.
    await expect(betaRow.getByRole("button", { name: /^(Expand|Collapse) / })).toHaveCount(0);
    await expect(teamSection.getByText("No pages inside")).toHaveCount(0);
    const iconX = async (row: typeof alphaRow): Promise<number> => (await row.locator(".sb-emoji").boundingBox())!.x;
    await page.mouse.move(900, 600);
    expect((await iconX(betaRow)) - (await iconX(alphaRow))).toBe(8);

    // Total rows in General stays 2 (Alpha + Beta), and Alpha is not nested under itself.
    await expect(teamSection.locator(".sb-page")).toHaveCount(2);
    await expect(teamSection.locator(`.sb-page[data-page-id="${alphaId}"]`)).toHaveCount(1);
    await expect(teamSection.locator(`.sb-page[data-page-id="${betaId}"]`)).toHaveCount(1);
  });
});

/** A team-root leaf "Solo", and "Parent" holding the leaf "Nested". */
async function seedLeaves(page: Page, context: BrowserContext): Promise<void> {
  const user = await signIn(context, { email: uniqueEmail("cuj14leaf"), name: "Leaf Tester" });
  const headers = {
    Origin: new URL(process.env["BASE_URL"] ?? "http://localhost:4319/").origin,
    "X-TN-Account": String(user.accountIndex),
    "X-TN-User": user.userId,
  };
  const api = `/api/v1/workspaces/${user.workspaceId}`;
  const ws = (await (await context.request.get(api, { headers })).json()) as { teams: { id: string; name: string }[] };
  const teamId = ws.teams.find((t) => t.name === "General")!.id;
  const create = async (title: string, parentPageId: string | null): Promise<string> => {
    const res = await context.request.post(`${api}/pages`, { headers, data: { teamId, parentPageId, afterId: null, title } });
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as { id?: string; page?: { id: string } };
    return body.page?.id ?? body.id!;
  };
  await create("Solo", null);
  await create("Nested", await create("Parent", null));
  await page.goto(`/u/${user.accountIndex}/w/${user.slug}`);
}

for (const { name, use } of [
  { name: "phone drawer", use: pixel7 },
  { name: "wide touch screen", use: { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true } },
]) {
  test.describe(`CUJ-14 leaf rows, ${name}`, () => {
    test.use(use);
    test("a page with nothing inside has no chevron and lines up with its siblings", async ({ page, context }) => {
      await seedLeaves(page, context);
      if (name === "phone drawer") await openDrawer(page);
      const team = page.locator(".sb-team-section").filter({ hasText: "General" });
      const row = (title: string) => team.locator(".sb-page[data-page-id]").filter({ has: page.getByText(title, { exact: true }) });
      const iconX = async (title: string): Promise<number> => (await row(title).locator(".sb-emoji").boundingBox())!.x;
      await team.getByRole("button", { name: "Expand Parent", exact: true }).tap();
      await expect(row("Nested")).toBeVisible();
      for (const title of ["Solo", "Nested"]) {
        await expect(row(title).getByRole("button", { name: /^(Expand|Collapse) / })).toHaveCount(0);
      }
      expect(await iconX("Solo")).toBe(await iconX("Parent"));
      expect((await iconX("Nested")) - (await iconX("Parent"))).toBe(8);
    });
  });
}
