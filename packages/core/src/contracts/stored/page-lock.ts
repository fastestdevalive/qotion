import { z } from "zod";

// A locked page's body, v1: encrypted in the browser. The server checks the shape and never sees a password or a data key

export const PAGE_LOCK_VERSION = 1;
/** What new locks and new passwords use. Raise it freely: existing locks keep their own count */
export const PAGE_LOCK_ITERATIONS = 600_000;
/** The lowest count accepted. Locks made with it can't be opened once this is raised */
export const PAGE_LOCK_MIN_ITERATIONS = 600_000;
/** A stored value above this would only hang the browser that tries to unlock */
export const PAGE_LOCK_MAX_ITERATIONS = 10_000_000;
export const PAGE_LOCK_BODY_MAX_BYTES = 8 * 1024 * 1024;

const DATA_KEY_BYTES = 32;
const GCM_TAG_BYTES = 16;
const base64Length = (bytes: number): number => 4 * Math.ceil(bytes / 3);
const base64Of = (bytes: number) => z.base64().length(base64Length(bytes));

/** Longest base64 text of an encrypted or plain body */
export const PAGE_LOCK_BODY_MAX_CHARS = base64Length(PAGE_LOCK_BODY_MAX_BYTES + GCM_TAG_BYTES);

const Nonce = base64Of(12);

export const PageLockKey = z
  .object({
    v: z.literal(PAGE_LOCK_VERSION),
    /** New for every lock, so a tab that still holds the key of an earlier lock cannot write over this one */
    keyId: z.uuid(),
    kdf: z.object({
      name: z.literal("PBKDF2-SHA-256"),
      iterations: z.number().int().min(PAGE_LOCK_MIN_ITERATIONS).max(PAGE_LOCK_MAX_ITERATIONS),
      salt: base64Of(16),
    }),
    cipher: z.literal("AES-256-GCM"),
    nonce: Nonce,
    /** The 256 bit data key, encrypted with the key made from the password */
    wrappedKey: base64Of(DATA_KEY_BYTES + GCM_TAG_BYTES),
  })
  .meta({ id: "PageLockKeyV1", description: "The password-wrapped data key of a locked page (stored JSONB, v1)" });
export type PageLockKey = z.infer<typeof PageLockKey>;

export const PageLockBody = z
  .object({
    /** The document schema version inside, which the server cannot read for itself */
    schemaVersion: z.number().int().min(1),
    nonce: Nonce,
    // No base64 regex: it is slow on megabytes, and a damaged text fails to decrypt anyway
    ciphertext: z.string().min(base64Length(GCM_TAG_BYTES)).max(PAGE_LOCK_BODY_MAX_CHARS),
  })
  .meta({ id: "PageLockBodyV1", description: "The encrypted Yjs state of a locked page's body" });
export type PageLockBody = z.infer<typeof PageLockBody>;

export const PageLockEnvelope = z
  .object({ v: z.literal(PAGE_LOCK_VERSION), key: PageLockKey, body: PageLockBody })
  .meta({ id: "PageLockEnvelopeV1", description: "Everything a browser needs, besides the password, to open a locked page" });
export type PageLockEnvelope = z.infer<typeof PageLockEnvelope>;

/** Shown with every write to a locked page. Made from the data key, it says nothing about the keys of the other parts */
export const PageLockWriteSecret = base64Of(DATA_KEY_BYTES).meta({
  id: "PageLockWriteSecret",
  description: "Proof that the caller opened the lock. The server keeps only its SHA-256",
});

/**
 * What a ciphertext is. It is the HKDF info that makes the part's own key from the data key, and the data
 * authenticated with it: moved to another page, lock or part, a ciphertext no longer decrypts
 */
export function pageLockContext(at: { pageId: string; keyId: string; part: "key" | "body" | "write" }): string {
  return `qotion-page-lock:v${PAGE_LOCK_VERSION}:${at.pageId}:${at.keyId}:${at.part}`;
}

/** What is authenticated with a body: its schema version is stored in the open next to it, and decides who may open it */
export const pageLockBodyData = (at: { pageId: string; keyId: string }, schemaVersion: number): string =>
  `${pageLockContext({ ...at, part: "body" })}:schema${schemaVersion}`;
