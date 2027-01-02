// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LockError } from "./crypto.ts";
import { LockScreen } from "./LockScreen.tsx";
import type { LockedSession } from "./sessionTypes.ts";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("crypto", { subtle: {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(unlock: LockedSession["unlock"], view: { unsaved: boolean; removed: boolean }) {
  const calls: string[] = [];
  const session = {
    unlock: (password: string) => {
      calls.push(`unlock ${password}`);
      return unlock(password);
    },
    discardParked: async () => void calls.push("discard parked"),
    discardUnsaved: async () => void calls.push("discard all"),
  } as unknown as LockedSession;
  render(<LockScreen session={session} view={{ status: "locked", ...view }} />);
  return calls;
}

function enter(password: string): void {
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
}
const confirm = (button: string): void => void fireEvent.click(within(screen.getByRole("dialog", { name: "Discard unsaved edits?" })).getByRole("button", { name: button }));

it("explains that unsaved edits need the earlier password, and unlocks without them only after a confirmation", async () => {
  const calls = show(vi.fn().mockRejectedValueOnce(new LockError("earlier-password")).mockResolvedValue(undefined), { unsaved: true, removed: false });
  enter("staple the battery");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("They need the earlier password");
  expect(alert.textContent).not.toContain("Wrong password");

  fireEvent.click(screen.getByRole("button", { name: "Discard the edits and unlock" }));
  confirm("Cancel");
  expect(calls).toEqual(["unlock staple the battery"]);
  fireEvent.click(screen.getByRole("button", { name: "Discard the edits and unlock" }));
  confirm("Discard edits");
  await waitFor(() => expect(calls.slice(1)).toEqual(["discard parked", "unlock staple the battery"]));
});

it("calls a wrong password wrong, and offers to discard what waits for the right one", async () => {
  const calls = show(() => Promise.reject(new LockError("wrong-password")), { unsaved: true, removed: false });
  enter("not it");
  expect((await screen.findByRole("alert")).textContent).toBe("Wrong password.");
  expect(screen.queryByRole("button", { name: "Discard the edits and unlock" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Discard them" }));
  confirm("Discard edits");
  expect(calls).toEqual(["unlock not it", "discard all"]);
});

it("says which password edits need whose lock is gone", () => {
  show(async () => undefined, { unsaved: true, removed: true });
  expect(screen.queryByText("This page is locked")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("Enter the password the page had then");
});
