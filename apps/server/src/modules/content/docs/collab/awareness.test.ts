import { describe, expect, it } from "vitest";
import { PageId, UserId } from "@tn/core/contracts";
import { MAX_OWNED_AWARENESS_IDS, colorFor, stampAwareness } from "./awareness.ts";
import { createRegistry } from "./registry.ts";

const ME = UserId.parse("01950000-0000-7000-8000-000000000001");
const OTHER = UserId.parse("01950000-0000-7000-8000-000000000002");
const PAGE = PageId.parse("01950000-0000-7000-8000-000000000099");
const SENDER = { userId: ME, userName: "Ada Lovelace" };
const OTHER_SENDER = { userId: OTHER, userName: "Grace Hopper" };

function stamp(
  states: Array<[number, Record<string, unknown>]>,
  opts: { owned?: Set<number>; removed?: number[] } = {},
) {
  const owned = opts.owned ?? new Set<number>();
  const docOwners = new Map<number, string>();
  const update = { states: new Map(states), removed: new Set(opts.removed ?? []) };
  stampAwareness({ sender: SENDER, owned, socketId: "sock-1", docOwners }, update);
  return { states: update.states, removed: update.removed, owned, docOwners };
}

describe("stampAwareness", () => {
  it("keeps the user's own state but replaces name with the session's and keeps a valid colour", () => {
    const { states } = stamp([[1, { user: { id: ME, name: "Admin", color: "#112233" }, cursor: { x: 1 } }]]);
    expect(states.get(1)).toEqual({ user: { id: ME, name: "Ada Lovelace", color: "#112233" }, cursor: { x: 1 } });
  });

  it.each([["#12345"], ["red"], [42], [undefined]])("derives a colour when the client sent %j", (color) => {
    const { states } = stamp([[1, { user: { id: ME, name: "x", color } }]]);
    expect(states.get(1)).toEqual({ user: { id: ME, name: "Ada Lovelace", color: colorFor(ME) } });
  });

  it.each([
    ["another user's id", { user: { id: OTHER, name: "x", color: "#112233" } }],
    ["no user", { cursor: 1 }],
    ["a user that is not an object", { user: "me" }],
    ["no id", { user: { name: "x" } }],
  ])("drops a state with %s", (_name, state) => {
    expect(stamp([[1, state]]).states.size).toBe(0);
  });

  it("lets a connection publish for a bounded number of client ids only", () => {
    const states: Array<[number, Record<string, unknown>]> = [];
    for (let id = 1; id <= MAX_OWNED_AWARENESS_IDS + 1; id += 1) states.push([id, { user: { id: ME } }]);
    const { states: kept, owned } = stamp(states);
    expect(kept.size).toBe(MAX_OWNED_AWARENESS_IDS);
    expect(owned.size).toBe(MAX_OWNED_AWARENESS_IDS);
    expect(kept.has(MAX_OWNED_AWARENESS_IDS + 1)).toBe(false);
  });

  it("keeps removals only for client ids the connection owns", () => {
    const { removed } = stamp([[1, { user: { id: ME } }]], { owned: new Set([1]), removed: [1, 99] });
    expect([...removed]).toEqual([1]);
  });

  it("refuses another live connection's client id (state and removal) and releases on disconnect", () => {
    const registry = createRegistry();
    const owners = registry.awarenessOwnersFor(PAGE);
    const ownedA = new Set<number>();
    const ownedB = new Set<number>();
    const info = { socket: {} as never, userId: ME, sessionId: "s1", claims: new Set<PageId>() };
    registry.addEntry({
      socketId: "sock-a",
      info,
      pageId: PAGE,
      workspaceId: "01950000-0000-7000-8000-000000000010" as never,
      userId: ME,
      sessionId: "s1",
      fixed: { editorOutdated: false, tooLarge: false },
      readOnlyReason: null,
      connection: undefined,
      closing: false,
      frozen: false,
      ownedAwareness: ownedA,
    });

    const first = { states: new Map([[42, { user: { id: ME, name: "Ada" } }]]), removed: new Set<number>() };
    stampAwareness({ sender: SENDER, owned: ownedA, socketId: "sock-a", docOwners: owners }, first);
    expect(first.states.has(42)).toBe(true);
    expect(owners.get(42)).toBe("sock-a");

    // B tries to take over clientId 42 and remove it
    const hijack = { states: new Map([[42, { user: { id: OTHER, name: "Grace" } }]]), removed: new Set([42]) };
    stampAwareness({ sender: OTHER_SENDER, owned: ownedB, socketId: "sock-b", docOwners: owners }, hijack);
    expect(hijack.states.size).toBe(0);
    expect(hijack.removed.size).toBe(0);
    expect(owners.get(42)).toBe("sock-a");

    // A disconnects: registry releases clientId 42 so a later connection can claim it
    registry.removeEntry("sock-a", PAGE);
    expect(owners.has(42)).toBe(false);

    const afterDisconnect = { states: new Map([[42, { user: { id: OTHER, name: "Grace" } }]]), removed: new Set<number>() };
    stampAwareness(
      { sender: OTHER_SENDER, owned: ownedB, socketId: "sock-b", docOwners: registry.awarenessOwnersFor(PAGE) },
      afterDisconnect,
    );
    expect(afterDisconnect.states.has(42)).toBe(true);
    expect(registry.awarenessOwnersFor(PAGE).get(42)).toBe("sock-b");
  });
});
