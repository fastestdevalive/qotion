import { PasskeyId, UserId, type Passkey, type PasskeyAssertion, type PasskeyCreationOptions } from "@tn/core/contracts";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../../common/api/index.ts";
import { PasskeyError } from "../../../../common/webauthn/passkey.ts";
import type { PasskeysApi } from "./api.ts";
import { createPasskeysStore } from "./store.ts";

const ADA = { account: 0, userId: UserId.parse("01950000-0000-7000-8000-000000000001") };
const BEA = { account: 1, userId: UserId.parse("01950000-0000-7000-8000-000000000002") };
const KEY: Passkey = { id: PasskeyId.parse("01950000-0000-7000-8000-0000000000c1"), name: "Laptop", createdAt: "2026-01-05T09:00:00.000Z", host: "localhost", usable: true };
const OLD_KEY: Passkey = { ...KEY, host: "old.example.com", usable: false };
const ANSWER: PasskeyAssertion = {
  id: "aWQ", rawId: "aWQ", type: "public-key", response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" },
};
const OPTIONS: PasskeyCreationOptions = {
  rp: { name: "Qotion" }, user: { id: "dQ", name: "ada@example.com", displayName: "Ada" }, challenge: "Yw", pubKeyCredParams: [],
};
const IDLE = { busy: null, error: null, creation: null, signInAgain: false };

function fakeApi(overrides: Partial<PasskeysApi> = {}): PasskeysApi {
  return {
    list: async () => [KEY],
    confirm: async () => ANSWER,
    startAdd: async () => OPTIONS,
    finishAdd: async () => undefined,
    rename: async () => KEY,
    remove: async () => undefined,
    ...overrides,
  };
}

describe("passkeys store", () => {
  it("shows the list again after an action, and says it is busy meanwhile", async () => {
    const list = vi.fn<PasskeysApi["list"]>().mockResolvedValueOnce([]).mockResolvedValueOnce([KEY]);
    const store = createPasskeysStore(fakeApi({ list }));
    await store.actions.load(ADA);
    expect(store.getState()).toEqual({ ...IDLE, items: [] });
    const adding = store.actions.add();
    expect(store.getState().busy).toBe("add");
    expect(await adding).toBe(true);
    expect(store.getState()).toEqual({ ...IDLE, items: [KEY] });
  });

  it.each<[string, unknown, string]>([
    ["the browser's own reason", new PasskeyError("No passkey was created."), "No passkey was created."],
    ["the last way in", new ApiError("LAST_SIGN_IN_METHOD", "x", { status: 409 }), "Nothing else would let you sign in here. Add another passkey before you remove this one."],
    ["anything else", new Error("boom"), "Couldn't remove the passkey. Try again."],
  ])("keeps the list and explains %s", async (_name, err, text) => {
    const store = createPasskeysStore(fakeApi({ remove: () => Promise.reject(err) }));
    await store.actions.load(ADA);
    expect(await store.actions.remove(KEY.id)).toBe(false);
    expect(store.getState()).toEqual({ ...IDLE, items: [KEY], error: text });
  });

  it("treats a passkey that is already gone as removed", async () => {
    const list = vi.fn<PasskeysApi["list"]>().mockResolvedValueOnce([KEY]).mockResolvedValueOnce([]);
    const gone = new ApiError("NOT_FOUND", "x", { status: 404 });
    const store = createPasskeysStore(fakeApi({ list, remove: () => Promise.reject(gone) }));
    await store.actions.load(ADA);
    expect(await store.actions.remove(KEY.id)).toBe(true);
    expect(store.getState().items).toEqual([]);
  });

  it("drops an answer that arrives after the account changed", async () => {
    let answer: (items: Passkey[]) => void = () => undefined;
    const list = vi.fn<PasskeysApi["list"]>().mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValueOnce([]);
    const store = createPasskeysStore(fakeApi({ list }));
    const slow = store.actions.load(ADA);
    await store.actions.load(BEA);
    answer([KEY]);
    await slow;
    expect(store.getState().items).toEqual([]);
  });

  it("adds in two steps when a passkey works here, and keeps the confirmation while the new one is not created", async () => {
    const startAdd = vi.fn<PasskeysApi["startAdd"]>().mockResolvedValue(OPTIONS);
    const finishAdd = vi.fn<PasskeysApi["finishAdd"]>().mockRejectedValueOnce(new PasskeyError("Cancelled.")).mockResolvedValue(undefined);
    const store = createPasskeysStore(fakeApi({ startAdd, finishAdd }));
    await store.actions.load(ADA);
    expect(await store.actions.confirmAdd()).toBe(true);
    expect(startAdd).toHaveBeenCalledExactlyOnceWith(ADA, ANSWER);
    expect(await store.actions.add()).toBe(false);
    expect(store.getState()).toMatchObject({ error: "Cancelled.", creation: OPTIONS });
    expect(await store.actions.add()).toBe(true);
    expect(startAdd).toHaveBeenCalledOnce();
    expect(store.getState()).toEqual({ ...IDLE, items: [KEY] });
  });

  it("starts over when the server refuses the confirmed step", async () => {
    const refused = new ApiError("PASSKEY_REJECTED", "x", { status: 400 });
    const store = createPasskeysStore(fakeApi({ finishAdd: () => Promise.reject(refused) }));
    await store.actions.load(ADA);
    await store.actions.confirmAdd();
    expect(await store.actions.add()).toBe(false);
    expect(store.getState().creation).toBeNull();
  });

  it("confirms a removal only with a passkey that works here", async () => {
    const remove = vi.fn<PasskeysApi["remove"]>().mockResolvedValue(undefined);
    for (const [items, confirmation] of [[[OLD_KEY, KEY], ANSWER], [[OLD_KEY], undefined]] as const) {
      const store = createPasskeysStore(fakeApi({ list: async () => items, remove }));
      await store.actions.load(ADA);
      expect(await store.actions.remove(OLD_KEY.id)).toBe(true);
      expect(remove).toHaveBeenLastCalledWith(ADA, OLD_KEY.id, confirmation);
    }
  });

  it("asks for a new sign-in when the server does", async () => {
    const stale = new ApiError("SIGN_IN_AGAIN", "x", { status: 403 });
    const store = createPasskeysStore(fakeApi({ list: async () => [], startAdd: () => Promise.reject(stale) }));
    await store.actions.load(ADA);
    expect(await store.actions.add()).toBe(false);
    expect(store.getState()).toEqual({ ...IDLE, items: [], signInAgain: true });
  });
});
