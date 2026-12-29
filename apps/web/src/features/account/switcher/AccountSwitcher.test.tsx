// @vitest-environment jsdom
import {
  ACCOUNT_HEADER,
  type DeviceAccount,
  TeamId,
  UserId,
  WorkspaceId,
  type WorkspaceDetail,
  type WorkspaceSummary,
} from "@tn/core/contracts";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureApi } from "../../../common/api/index.ts";
import { setupDom } from "../../../test/dom.ts";
import { accountStore } from "../store.ts";
import { AccountSwitcher } from "./AccountSwitcher.tsx";
import { switcherStore } from "./store.ts";

setupDom();

const USER_0 = UserId.parse("01950000-0000-7000-8000-000000000001");
const USER_1 = UserId.parse("01950000-0000-7000-8000-000000000002");
const WS_0 = WorkspaceId.parse("01950000-0000-7000-8000-000000000010");
const WS_1 = WorkspaceId.parse("01950000-0000-7000-8000-000000000011");
const TEAM_0 = TeamId.parse("01950000-0000-7000-8000-000000000020");

const ACCOUNT_0: DeviceAccount = {
  index: 0,
  userId: USER_0,
  email: "ada@test.local",
  name: "Ada",
  image: null,
};

const ACCOUNT_1: DeviceAccount = {
  index: 1,
  userId: USER_1,
  email: "bob@test.local",
  name: "Bob",
  image: null,
};

const WORKSPACE_0: WorkspaceSummary = {
  id: WS_0,
  slug: "ada-1a2b",
  name: "Ada's workspace",
  icon: null,
  kind: "personal",
  role: "owner",
};

const WORKSPACE_1: WorkspaceSummary = {
  id: WS_1,
  slug: "bob-9z9z",
  name: "Bob's workspace",
  icon: null,
  kind: "shared",
  role: "member",
};

const WORKSPACE_DETAIL_0: WorkspaceDetail = {
  workspace: WORKSPACE_0,
  teams: [
    {
      id: TEAM_0,
      name: "General",
      icon: null,
      visibility: "open",
      kind: "team",
      isDefault: true,
      myRole: "owner",
    },
  ],
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function installFakeFetch(): void {
  const fetchFn: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    const headers = new Headers(init?.headers);
    const account = headers.get(ACCOUNT_HEADER);

    if (url === "/api/v1/accounts") {
      return jsonResponse({ accounts: [ACCOUNT_0, ACCOUNT_1] });
    }
    if (url === "/api/v1/workspaces") {
      return jsonResponse({ workspaces: account === "1" ? [WORKSPACE_1] : [WORKSPACE_0] });
    }
    if (url === `/api/v1/workspaces/${WS_0}`) {
      return jsonResponse(WORKSPACE_DETAIL_0);
    }
    return new Response("Not found", { status: 404 });
  };
  configureApi({ fetch: fetchFn });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AccountSwitcher", () => {
  it("opens with keyboard, renders account 1 links at /u/1/w/<slug>, and Escape returns focus", async () => {
    installFakeFetch();
    window.history.replaceState(null, "", "/u/0/w/ada-1a2b");
    await accountStore.actions.enterWorkspace(0, "ada-1a2b");

    const user = userEvent.setup();
    render(<AccountSwitcher />);

    const trigger = screen.getByRole("button", { name: /Ada's workspace/i });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.focus();
    await user.keyboard("{Enter}");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    const bobLink = await screen.findByRole("link", { name: /Bob's workspace/i });
    expect(bobLink.getAttribute("href")).toBe("/u/1/w/bob-9z9z");

    const addAccountLink = screen.getByRole("link", { name: /Add another account/i });
    expect(addAccountLink.getAttribute("href")).toBe("/sign-in?next=%2Fu%2F0%2Fw%2Fada-1a2b");

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    });
    expect(document.activeElement).toBe(trigger);
  });

  it("offers per-account Log out and Log out of all accounts", async () => {
    installFakeFetch();
    window.history.replaceState(null, "", "/u/0/w/ada-1a2b");
    await accountStore.actions.enterWorkspace(0, "ada-1a2b");
    const user = userEvent.setup();
    render(<AccountSwitcher />);
    await user.click(screen.getByRole("button", { name: /Ada's workspace/i }));
    expect(await screen.findByRole("button", { name: "Log out bob@test.local" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log out of all accounts" })).toBeTruthy();
  });

  it.each([true, false])("offers Change server only inside the phone app (%s)", async (inApp) => {
    installFakeFetch();
    const postMessage = vi.fn();
    if (inApp) vi.stubGlobal("ReactNativeWebView", { postMessage });
    window.history.replaceState(null, "", "/u/0/w/ada-1a2b");
    await accountStore.actions.enterWorkspace(0, "ada-1a2b");
    const user = userEvent.setup();
    render(<AccountSwitcher />);
    await user.click(screen.getByRole("button", { name: /Ada's workspace/i }));
    const button = screen.queryByRole("button", { name: "Change server" });
    expect(button !== null).toBe(inApp);
    if (button === null) return;
    await user.click(button);
    expect(postMessage).toHaveBeenCalledWith(JSON.stringify({ type: "change-server" }));
  });

  it("offline, disables log out and says why", async () => {
    installFakeFetch();
    window.history.replaceState(null, "", "/u/0/w/ada-1a2b");
    await accountStore.actions.enterWorkspace(0, "ada-1a2b");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const user = userEvent.setup();
    render(<AccountSwitcher />);
    await user.click(screen.getByRole("button", { name: /Ada's workspace/i }));

    expect(await screen.findByText(/Logging out needs a connection/)).toBeTruthy();
    for (const name of ["Log out bob@test.local", "Log out of all accounts"]) {
      expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    }
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("keeps log out disabled and the notice shown while Retry reloads offline", async () => {
    installFakeFetch();
    window.history.replaceState(null, "", "/u/0/w/ada-1a2b");
    await accountStore.actions.enterWorkspace(0, "ada-1a2b");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const user = userEvent.setup();
    render(<AccountSwitcher />);
    await user.click(screen.getByRole("button", { name: /Ada's workspace/i }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    const logout = screen.getByRole("button", { name: "Log out bob@test.local" });
    const seen: string[] = [];
    const unsubscribe = switcherStore.subscribe(() => seen.push(switcherStore.getState().status));

    await user.click(retry);
    await waitFor(() => expect(seen.length).toBeGreaterThan(1));
    unsubscribe();

    expect(new Set(seen)).toEqual(new Set(["offline"]));
    expect(logout.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Logging out needs a connection/)).toBeTruthy();
    expect(document.activeElement).toBe(retry);
  });

  it("offers Invite members only to a role that can invite", async () => {
    installFakeFetch();
    window.history.replaceState(null, "", "/u/0/w/ada-1a2b");
    await accountStore.actions.enterWorkspace(0, "ada-1a2b");
    const state = accountStore.getState();
    const spy = vi.spyOn(accountStore, "getState");
    const as = (role: "owner" | "member") => {
      const next = { ...state, workspace: { ...WORKSPACE_DETAIL_0, workspace: { ...WORKSPACE_1, role } } };
      spy.mockReturnValue(next);
    };
    const user = userEvent.setup();
    as("member");
    const member = render(<AccountSwitcher />);
    await user.click(screen.getByRole("button", { name: /Bob's workspace/i }));
    expect(await screen.findByRole("link", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Invite members" })).toBeNull();
    member.unmount();
    as("owner");
    render(<AccountSwitcher />);
    await user.click(screen.getByRole("button", { name: /Bob's workspace/i }));
    expect(await screen.findByRole("link", { name: "Invite members" })).toBeTruthy();
  });

  it("moves focus with the arrow keys and closes on Cmd+K", async () => {
    installFakeFetch();
    window.history.replaceState(null, "", "/u/0/w/ada-1a2b");
    await accountStore.actions.enterWorkspace(0, "ada-1a2b");
    const user = userEvent.setup();
    render(<AccountSwitcher />);
    const trigger = screen.getByRole("button", { name: /Ada's workspace/i });
    await user.click(trigger);
    const own = await screen.findByRole("link", { name: /Ada's workspace/i });
    await waitFor(() => expect(document.activeElement).toBe(own));

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Log out bob@test.local" }));
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(own);

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Log out of all accounts" }));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Settings" }));

    for (const shortcut of ["{Meta>}k{/Meta}", "{Meta>}p{/Meta}", "{Meta>}\\{/Meta}"]) {
      if (trigger.getAttribute("aria-expanded") === "false") await user.click(trigger);
      await user.keyboard(shortcut);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    }
  });
});
