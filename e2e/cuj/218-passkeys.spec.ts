import { expect as baseExpect, test, type CDPSession } from "@playwright/test";
import { signIn } from "../helpers/auth.ts";
import { uniqueEmail } from "../helpers/ids.ts";

const expect = baseExpect.configure({ timeout: 20_000 });

test("add a passkey, keep the last one, add and remove a second, sign out and sign in with it", async ({ page, context, baseURL }) => {
  test.skip(new URL(baseURL ?? "http://localhost").hostname !== "localhost", "passkeys need the host name of APP_URL");
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await plugIn(cdp, "internal");

  const { slug } = await signIn(context, { email: uniqueEmail("cuj218"), name: "Passkey Tester" });
  await page.goto(`/u/0/w/${slug}/settings/account`);
  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.getByRole("button", { name: "Remove Passkey" })).toBeVisible();

  await page.getByRole("button", { name: "Remove Passkey" }).click();
  await page.getByRole("dialog", { name: "Remove passkey?" }).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("Nothing else would let you sign in here.")).toBeVisible();

  await page.getByRole("button", { name: "Add passkey" }).click();
  await page.getByRole("dialog", { name: "Confirm it's you" }).getByRole("button", { name: "Continue" }).click();
  const create = page.getByRole("dialog", { name: "Create the new passkey" }).getByRole("button", { name: "Create passkey" });
  await expect(create).toBeVisible();
  const second = await plugIn(cdp, "usb");
  await create.click();
  await expect(page.getByRole("button", { name: "Remove Passkey" })).toHaveCount(2);

  await page.getByRole("button", { name: "Remove Passkey" }).last().click();
  await page.getByRole("dialog", { name: "Remove passkey?" }).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Passkey" })).toHaveCount(1);
  // The device keeps its passkey and would offer it at sign-in
  await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: second });

  await context.clearCookies();
  await page.goto(`/u/0/w/${slug}`);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(page).toHaveURL(new RegExp(`/u/0/w/${slug}$`));
});

/** An authenticator that approves by itself; a second one stands for another device, which holds no passkey yet */
async function plugIn(cdp: CDPSession, transport: "internal" | "usb"): Promise<string> {
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport,
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return authenticatorId;
}
