import { type PageSummary } from "@tn/core/contracts";
import { isDocPending, subscribePending } from "../../common/offline/pending.ts";
import { pageLockApi, type LockRef, type PageLockApi } from "./api.ts";
import { fromBase64 } from "./base64.ts";
import { assertBodyVersion } from "./bodyVersion.ts";
import { createLock, writeSecretOf } from "./crypto.ts";
import { codeOf } from "./saving.ts";
import type { NewLock } from "./sessionTypes.ts";

const ATTEMPTS_MAX = 5;
const SENT_WAIT_MS = 5_000;

export type LockFailure = "unsent" | "blocked" | "busy";

export class LockPageError extends Error {
  readonly reason: LockFailure;
  constructor(reason: LockFailure) {
    super(reason);
    this.name = "LockPageError";
    this.reason = reason;
  }
}

/**
 * Encrypts the page as the server has it now and hands it back. An edit that arrives in between makes the server
 * refuse, and the next round encrypts that edit too
 */
export async function lockPage(ref: LockRef, password: string, api: PageLockApi = pageLockApi): Promise<{ page: PageSummary; lock: NewLock }> {
  if (!(await waitForSent(ref))) throw new LockPageError("unsent");
  for (let attempt = 0; attempt < ATTEMPTS_MAX; attempt += 1) {
    const source = await api.source(ref);
    if (source.blockers.length > 0) throw new LockPageError("blocked");
    assertBodyVersion(source.schemaVersion);
    const state = fromBase64(source.ydoc);
    const { envelope, pageKey } = await createLock({ pageId: ref.pageId, password, body: { state, schemaVersion: source.schemaVersion } });
    try {
      const { page, revision } = await api.lock(ref, { base: source.base, envelope, writeSecret: await writeSecretOf(pageKey) });
      return { page, lock: { pageKey, key: envelope.key, revision, state } };
    } catch (err) {
      if (codeOf(err) !== "STALE_VERSION") throw err;
    }
  }
  throw new LockPageError("busy");
}

/** What this browser typed has to be on the server first, or the lock would leave it behind */
function waitForSent({ userId, pageId }: LockRef): Promise<boolean> {
  if (!isDocPending(userId, pageId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (sent: boolean): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve(sent);
    };
    const timer = setTimeout(() => done(false), SENT_WAIT_MS);
    const unsubscribe = subscribePending(() => {
      if (!isDocPending(userId, pageId)) done(true);
    });
  });
}
