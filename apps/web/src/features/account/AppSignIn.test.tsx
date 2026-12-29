// @vitest-environment jsdom
import { UserId } from "@tn/core/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { navigate } from "../../common/routing/index.ts";
import { setupDom } from "../../test/dom.ts";
import { AppSignIn } from "./AppSignIn.tsx";
import { accountStore } from "./store.ts";
import type { AccountState } from "./storeFlows.ts";

setupDom();

const ADA = {
  index: 0,
  userId: UserId.parse("01950000-0000-7000-8000-000000000001"),
  email: "ada@example.com",
  name: "Ada",
  image: null,
};
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const LINK = `/app-sign-in?code_challenge=${CHALLENGE}&redirect_uri=${encodeURIComponent("qotion://auth")}`;

function show(path: string, state: Partial<AccountState>): void {
  vi.spyOn(accountStore, "getState").mockReturnValue({ ...accountStore.getState(), ...state });
  navigate(path);
  render(<AppSignIn />);
}

afterEach(() => {
  vi.restoreAllMocks();
  navigate("/");
});

describe("AppSignIn", () => {
  it("asks for a code only after the user picks an account", async () => {
    const createAppCode = vi.spyOn(accountStore.actions, "createAppCode").mockRejectedValue(new Error("Too many requests"));
    show(LINK, { status: "ready", accounts: [ADA] });
    const button = await screen.findByRole("button", { name: "Continue as ada@example.com" });
    expect(createAppCode).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(createAppCode).toHaveBeenCalledWith(ADA, { codeChallenge: CHALLENGE, redirectUri: "qotion://auth" });
    expect((await screen.findByRole("alert")).textContent).toContain("Too many requests");
  });

  it("goes to sign-in first, and comes back here after it", async () => {
    show(LINK, { status: "signed-out", accounts: [] });
    await waitFor(() => expect(window.location.pathname).toBe("/sign-in"));
    expect(new URLSearchParams(window.location.search).get("next")).toBe(LINK);
  });

  it("offers no account for a link that would send the code elsewhere", () => {
    show(`/app-sign-in?code_challenge=${CHALLENGE}&redirect_uri=https://evil.example`, { status: "ready", accounts: [ADA] });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("not valid");
  });
});
