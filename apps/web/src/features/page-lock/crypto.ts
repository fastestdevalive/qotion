// WebCrypto only: every lock has a random data key, the password wraps it, and each part has its own key made from it
import {
  PAGE_LOCK_ITERATIONS,
  PAGE_LOCK_MAX_ITERATIONS,
  PAGE_LOCK_MIN_ITERATIONS,
  PAGE_LOCK_VERSION,
  pageLockBodyData,
  pageLockContext,
  type PageLockBody,
  type PageLockEnvelope,
  type PageLockKey,
} from "@tn/core/contracts";
import { randomUuid } from "../../common/id/randomUuid.ts";
import { fromBase64, toBase64 } from "./base64.ts";

const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const DATA_KEY_BYTES = 32;
const WRITE_SECRET_BYTES = 32;

export type LockErrorKind =
  | "wrong-password"
  | "damaged"
  | "unsupported"
  /** Right for the page, but edits this tab locked away are under an earlier lock */
  | "earlier-password"
  /** Right for those edits, which are open now, but not for the page */
  | "current-password";

export class LockError extends Error {
  readonly kind: LockErrorKind;
  constructor(kind: LockErrorKind) {
    super(kind);
    this.name = "LockError";
    this.kind = kind;
  }
}

/** An open lock. The key cannot be exported from the browser's crypto, so nothing can store it by accident */
export interface PageKey {
  readonly pageId: string;
  readonly keyId: string;
  readonly root: CryptoKey;
}

interface Body {
  state: Uint8Array;
  schemaVersion: number;
}

/** Browsers offer WebCrypto on https and localhost only */
export const canEncrypt = (): boolean => webCrypto() !== undefined;

// eslint-disable-next-line no-restricted-syntax -- the one place that asks for it, and says so when it is missing
const webCrypto = (): SubtleCrypto | undefined => globalThis.crypto?.subtle;

function subtle(): SubtleCrypto {
  const found = webCrypto();
  if (found === undefined) throw new LockError("unsupported");
  return found;
}

export async function createLock(input: { pageId: string; password: string; body: Body }): Promise<{ envelope: PageLockEnvelope; pageKey: PageKey }> {
  const { pageId, password } = input;
  const raw = randomBytes(DATA_KEY_BYTES);
  try {
    const key = await wrap({ pageId, keyId: randomUuid(), password, raw });
    const pageKey = await importPageKey({ pageId, keyId: key.keyId }, raw);
    return { envelope: { v: PAGE_LOCK_VERSION, key, body: await sealBody(pageKey, input.body) }, pageKey };
  } finally {
    raw.fill(0);
  }
}

/** Opens the lock with its password; `wrong-password` when it does not fit */
export async function openLock(input: { pageId: string; password: string; key: PageLockKey }): Promise<PageKey> {
  const raw = await unwrap(input);
  try {
    return await importPageKey({ pageId: input.pageId, keyId: input.key.keyId }, raw);
  } finally {
    raw.fill(0);
  }
}

/** The same data key under a new password: the body stays as it is */
export async function changePassword(input: { pageId: string; password: string; newPassword: string; key: PageLockKey }): Promise<PageLockKey> {
  const raw = await unwrap(input);
  try {
    return await wrap({ pageId: input.pageId, keyId: input.key.keyId, password: input.newPassword, raw });
  } finally {
    raw.fill(0);
  }
}

export async function sealBody(pageKey: PageKey, { state, schemaVersion }: Body): Promise<PageLockBody> {
  const nonce = randomBytes(NONCE_BYTES);
  const params = gcm(nonce, pageLockBodyData(pageKey, schemaVersion));
  const ciphertext = await subtle().encrypt(params, await partKey(pageKey, "body"), new Uint8Array(state));
  return { schemaVersion, nonce: toBase64(nonce), ciphertext: toBase64(new Uint8Array(ciphertext)) };
}

/** The Yjs state inside; `damaged` when the text or its version was changed, or it belongs to another page or lock */
export async function openBody(pageKey: PageKey, body: PageLockBody): Promise<Uint8Array> {
  try {
    const params = gcm(fromBase64(body.nonce), pageLockBodyData(pageKey, body.schemaVersion));
    return new Uint8Array(await subtle().decrypt(params, await partKey(pageKey, "body"), fromBase64(body.ciphertext)));
  } catch {
    throw new LockError("damaged");
  }
}

/** Shows the server that this tab opened the lock, without telling it anything about the other keys */
export async function writeSecretOf(pageKey: PageKey): Promise<string> {
  return toBase64(new Uint8Array(await subtle().deriveBits(derivation(pageKey, "write"), pageKey.root, 8 * WRITE_SECRET_BYTES)));
}

type Part = Parameters<typeof pageLockContext>[0]["part"];

function partKey(pageKey: PageKey, part: Part): Promise<CryptoKey> {
  return subtle().deriveKey(derivation(pageKey, part), pageKey.root, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** The data key is random already, so HKDF needs no salt */
function derivation(pageKey: PageKey, part: Part): HkdfParams {
  return { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode(pageLockContext({ ...pageKey, part })) };
}

interface Wrapping {
  pageId: string;
  keyId: string;
  password: string;
  raw: Uint8Array<ArrayBuffer>;
}

async function wrap({ pageId, keyId, password, raw }: Wrapping): Promise<PageLockKey> {
  const salt = randomBytes(SALT_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  const iterations = PAGE_LOCK_ITERATIONS;
  const wrapping = await passwordKey({ password, salt, iterations });
  const wrapped = await subtle().encrypt(gcm(nonce, pageLockContext({ pageId, keyId, part: "key" })), wrapping, raw);
  return {
    v: PAGE_LOCK_VERSION,
    keyId,
    kdf: { name: "PBKDF2-SHA-256", iterations, salt: toBase64(salt) },
    cipher: "AES-256-GCM",
    nonce: toBase64(nonce),
    wrappedKey: toBase64(new Uint8Array(wrapped)),
  };
}

async function unwrap({ pageId, password, key }: { pageId: string; password: string; key: PageLockKey }): Promise<Uint8Array<ArrayBuffer>> {
  assertSupported(key);
  const { iterations, salt } = key.kdf;
  const wrapping = await passwordKey({ password, salt: fromBase64(salt), iterations });
  try {
    const params = gcm(fromBase64(key.nonce), pageLockContext({ pageId, keyId: key.keyId, part: "key" }));
    return new Uint8Array(await subtle().decrypt(params, wrapping, fromBase64(key.wrappedKey)));
  } catch {
    // GCM cannot tell a wrong password from a changed key
    throw new LockError("wrong-password");
  }
}

/** The server chooses what it sends: a weak derivation must not be accepted just because it was stored */
function assertSupported({ v, cipher, kdf }: PageLockKey): void {
  const strong = kdf.iterations >= PAGE_LOCK_MIN_ITERATIONS && kdf.iterations <= PAGE_LOCK_MAX_ITERATIONS;
  if (v !== PAGE_LOCK_VERSION || cipher !== "AES-256-GCM" || kdf.name !== "PBKDF2-SHA-256" || !strong) throw new LockError("unsupported");
}

async function passwordKey({ password, salt, iterations }: { password: string; salt: Uint8Array<ArrayBuffer>; iterations: number }): Promise<CryptoKey> {
  // Keyboards disagree on how they compose the same letter
  const text = new TextEncoder().encode(password.normalize("NFKC"));
  const material = await subtle().importKey("raw", text, "PBKDF2", false, ["deriveKey"]);
  const derivation = { name: "PBKDF2", hash: "SHA-256", salt, iterations };
  return subtle().deriveKey(derivation, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function importPageKey(of: { pageId: string; keyId: string }, raw: Uint8Array<ArrayBuffer>): Promise<PageKey> {
  return { ...of, root: await subtle().importKey("raw", raw, "HKDF", false, ["deriveKey", "deriveBits"]) };
}

function gcm(nonce: Uint8Array<ArrayBuffer>, authenticated: string): AesGcmParams {
  return { name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode(authenticated) };
}

const randomBytes = (length: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(length));
