// @vitest-environment jsdom
import { type DeviceAccount, UserId } from "@tn/core/contracts";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupDom } from "../../../test/dom.ts";
import { accountStore } from "../../account/index.ts";
import { toastStore } from "../../../common/ui/index.ts";
import { AccountTab } from "./AccountTab.tsx";

setupDom();

const ADA: DeviceAccount = {
  index: 0,
  userId: UserId.parse("01950000-0000-7000-8000-000000000001"),
  email: "ada@test.local",
  name: "Ada",
  image: null,
};

beforeEach(() => {
  vi.spyOn(accountStore.actions, "loadMeta").mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AccountTab", () => {
  it("shows the sign-in email and saves a trimmed name through the account store", async () => {
    vi.spyOn(accountStore, "getState").mockReturnValue({ ...accountStore.getState(), current: { index: 0, user: ADA } });
    const rename = vi.spyOn(accountStore.actions, "rename").mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<AccountTab />);

    expect(screen.getByText("ada@test.local")).toBeTruthy();
    expect(screen.queryByText("Your sign-in email")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Email" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    const name = screen.getByLabelText("Preferred name");
    await user.clear(name);
    expect(screen.getByText("Name can't be empty.")).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    await user.type(name, "  Ada L  ");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith("Ada L"));
    await waitFor(() => expect(toastStore.getState().at(-1)?.message).toBe("Saved"));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Preferred name" }));
  });

  it("shows an alert when saving fails", async () => {
    vi.spyOn(accountStore, "getState").mockReturnValue({ ...accountStore.getState(), current: { index: 0, user: ADA } });
    vi.spyOn(accountStore.actions, "rename").mockRejectedValue(new Error("boom"));
    const user = userEvent.setup();
    render(<AccountTab />);
    const name = screen.getByLabelText("Preferred name");
    await user.clear(name);
    await user.type(name, "Bea");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not save/i);
  });
});
