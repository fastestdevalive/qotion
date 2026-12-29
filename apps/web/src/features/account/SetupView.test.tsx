// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../common/api/index.ts";
import { navigate } from "../../common/routing/index.ts";
import { setupDom } from "../../test/dom.ts";
import * as passkeyApi from "./passkeyApi.ts";
import { SetupView } from "./SetupView.tsx";
import { accountStore } from "./store.ts";

setupDom();

vi.mock("./passkeyApi.ts", () => ({ readSetupLink: vi.fn(), finishSetup: vi.fn(), signInWithPasskey: vi.fn() }));

const invalid = new ApiError("SETUP_LINK_INVALID", "gone", { status: 410 });

function openLink(user: { name: string; email: string } | null): void {
  vi.mocked(passkeyApi.readSetupLink).mockResolvedValue({ user });
  window.history.replaceState(null, "", "/setup#token-1");
  render(<SetupView />);
}

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  navigate("/");
});

describe("SetupView", () => {
  it("creates the first account and opens it, with the token gone from the address bar", async () => {
    const finish = vi.spyOn(accountStore.actions, "finishSignIn").mockResolvedValue("/u/0/w/ada");
    openLink(null);
    await screen.findByRole("heading", { name: "Create your account" });
    expect(window.location.hash).toBe("");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Create account with a passkey" }));
    expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
    expect(passkeyApi.finishSetup).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Name"), " Ada ");
    await user.type(screen.getByLabelText("Email"), "Ada@Example.com");
    await user.click(screen.getByRole("button", { name: "Create account with a passkey" }));
    await waitFor(() => expect(window.location.pathname).toBe("/u/0/w/ada"));
    expect(passkeyApi.finishSetup).toHaveBeenCalledWith({ token: "token-1", account: { name: "Ada", email: "ada@example.com" } });
    expect(finish).toHaveBeenCalledWith({ next: null, isNew: true });
  });

  it("asks an existing user only for a passkey", async () => {
    vi.mocked(passkeyApi.finishSetup).mockRejectedValue(invalid);
    openLink({ name: "Ada", email: "ada@example.com" });
    await screen.findByText(/ada@example\.com/);
    expect(screen.queryByLabelText("Email")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Create a passkey" }));
    expect(passkeyApi.finishSetup).toHaveBeenCalledWith({ token: "token-1" });
    // Someone used the link in between
    await screen.findByRole("heading", { name: "This link doesn't work" });
  });

  it("explains a dead link, and picks up a new one opened in the same tab", async () => {
    vi.mocked(passkeyApi.readSetupLink).mockRejectedValueOnce(invalid).mockResolvedValueOnce({ user: null });
    window.history.replaceState(null, "", "/setup#old");
    render(<SetupView />);
    await screen.findByRole("heading", { name: "This link doesn't work" });
    act(() => {
      window.history.replaceState(null, "", "/setup#new");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await screen.findByRole("heading", { name: "Create your account" });
    expect(passkeyApi.readSetupLink).toHaveBeenLastCalledWith("new");
  });
});
