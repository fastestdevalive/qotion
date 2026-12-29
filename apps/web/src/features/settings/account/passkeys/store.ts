import type { Passkey, PasskeyCreationOptions, PasskeyId } from "@tn/core/contracts";
import { ApiError } from "../../../../common/api/index.ts";
import { PasskeyError, passkeyErrorText } from "../../../../common/webauthn/passkey.ts";
import { passkeysApi, type PasskeysApi, type PasskeysContext } from "./api.ts";

type PasskeyAction = "confirm" | "add" | "rename" | "remove";

export interface PasskeysState {
  /** Null until the first load answers */
  items: readonly Passkey[] | null;
  /** The action in flight; one at a time, because each may need the user's fingerprint */
  busy: PasskeyAction | null;
  error: string | null;
  /** Set once the user has confirmed: the new passkey can be created, for the next 5 minutes */
  creation: PasskeyCreationOptions | null;
  /** The server wants a fresh sign-in, as this user has no passkey to confirm with */
  signInAgain: boolean;
}

export interface PasskeysStore {
  getState(): PasskeysState;
  subscribe(listener: () => void): () => void;
  actions: {
    /** Shows `ctx`'s passkeys and drops whatever another account left */
    load(ctx: PasskeysContext): Promise<void>;
    /** Asks for a passkey the user has and fills `creation`. Apart from `add`, so that each browser prompt follows a click */
    confirmAdd(): Promise<boolean>;
    /** These resolve to whether it worked; the reason is in `error` or `signInAgain` */
    add(): Promise<boolean>;
    /** Forgets the confirmation and the last error */
    clearAdd(): void;
    rename(id: PasskeyId, name: string): Promise<boolean>;
    remove(id: PasskeyId): Promise<boolean>;
  };
}

const INITIAL: PasskeysState = { items: null, busy: null, error: null, creation: null, signInAgain: false };

/** Whether the server will ask for one of the user's passkeys before a change */
export const mustConfirm = (items: readonly Passkey[] | null): boolean => (items ?? []).some((passkey) => passkey.usable);

const FAILED_TEXT = {
  load: "Couldn't load your passkeys. Try again.",
  confirm: "Couldn't confirm it's you. Try again.",
  add: "Couldn't add the passkey. Try again.",
  rename: "Couldn't rename the passkey. Try again.",
  remove: "Couldn't remove the passkey. Try again.",
} as const;

export function createPasskeysStore(api: PasskeysApi = passkeysApi): PasskeysStore {
  let state = INITIAL;
  let ctx: PasskeysContext | null = null;
  const listeners = new Set<() => void>();
  const setState = (patch: Partial<PasskeysState>): void => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  async function run(action: PasskeyAction, go: (ctx: PasskeysContext) => Promise<unknown>): Promise<boolean> {
    const started = ctx;
    if (started === null || state.busy !== null) return false;
    setState({ busy: action, error: null, signInAgain: false });
    const failure = await go(started).then(
      () => null,
      // Already gone (removed in another tab): the fresh list below shows it
      (err: unknown) => (action === "remove" && hasCode(err, "NOT_FOUND") ? null : { err }),
    );
    // Also after a refusal: it can mean the list here is out of date
    const items = await api.list(started).catch(() => null);
    if (ctx !== started) return false;
    const outcome = failure === null ? { error: items === null ? FAILED_TEXT.load : null } : explain(action, failure.err);
    setState({ busy: null, ...(items === null ? {} : { items }), ...outcome });
    return failure === null;
  }

  async function add(started: PasskeysContext): Promise<void> {
    const options = state.creation ?? (await api.startAdd(started));
    await api.finishAdd(started, options);
    if (ctx === started) setState({ creation: null });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actions: {
      async load(next) {
        ctx = next;
        setState(INITIAL);
        try {
          const items = await api.list(next);
          if (ctx === next) setState({ items });
        } catch {
          if (ctx === next) setState({ error: FAILED_TEXT.load });
        }
      },
      confirmAdd: () =>
        run("confirm", async (c) => {
          const creation = await api.startAdd(c, await api.confirm(c, { action: "add" }));
          if (ctx === c) setState({ creation });
        }),
      add: () => run("add", add),
      clearAdd: () => setState({ creation: null, error: null }),
      rename: (id, name) => run("rename", (c) => api.rename(c, id, name)),
      remove: (id) =>
        run("remove", async (c) => {
          const confirmation = mustConfirm(state.items) ? await api.confirm(c, { action: "remove", passkeyId: id }) : undefined;
          await api.remove(c, id, confirmation);
        }),
    },
  };
}

function explain(action: PasskeyAction, err: unknown): Partial<PasskeysState> {
  // A cancelled prompt can be repeated; after the server's refusal the confirmation is used up
  const creation = err instanceof PasskeyError ? {} : { creation: null };
  if (hasCode(err, "SIGN_IN_AGAIN")) return { ...creation, signInAgain: true };
  return { ...creation, error: passkeyErrorText(err) ?? FAILED_TEXT[action] };
}

const hasCode = (err: unknown, code: string): boolean => err instanceof ApiError && err.code === code;

export const passkeysStore = createPasskeysStore();
