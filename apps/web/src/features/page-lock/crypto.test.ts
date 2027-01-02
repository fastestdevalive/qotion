import { pageLockBodyData, PageLockEnvelope, PageLockWriteSecret } from "@tn/core/contracts";
import { describe, expect, it, vi } from "vitest";
import { fromBase64, toBase64 } from "./base64.ts";
import { changePassword, createLock, openBody, openLock, sealBody, writeSecretOf } from "./crypto.ts";

vi.setConfig({ testTimeout: 60_000 });

const pageId = "01950000-0000-7000-8000-000000000030";
const password = "correct horse battery";
/** The contract's `page-lock/v1.json` fixture */
const FIRST_VERSION = {
  v: 1,
  key: {
    v: 1,
    keyId: "8d67782f-be45-4092-8c40-e5ff34d1a56b",
    kdf: { name: "PBKDF2-SHA-256", iterations: 600000, salt: "As9P/18or+JkCRgUzwbraQ==" },
    cipher: "AES-256-GCM",
    nonce: "QKyy5I6YPgzNHlMm",
    wrappedKey: "vctvm6oDOYyDycTOf7g8ff5OStbzqcuOGZtnktLw6pKIyzRdEqptHIfs0VI/F6pQ",
  },
  body: { schemaVersion: 5, nonce: "NU+yYX5szrL1iUY8", ciphertext: "G5SCDL+D4v5JcMGJoD5OXx8HjID/Sf10MWqfpq/LQOPpqHUQ" },
};
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const read = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const lock = () => createLock({ pageId, password, body: { state: text("dear diary"), schemaVersion: 5 } });

/** Changes one byte of a base64 text */
function flip(value: string): string {
  const bytes = fromBase64(value);
  bytes[3] = (bytes[3] ?? 0) ^ 1;
  return toBase64(bytes);
}

describe("page lock crypto", () => {
  it("opens with the password it was made with, however the letters were composed", async () => {
    const { envelope } = await createLock({ pageId, password: "caf\u00e9 noir", body: { state: text("dear diary"), schemaVersion: 5 } });
    const pageKey = await openLock({ pageId, password: "cafe\u0301 noir", key: envelope.key });
    expect(read(await openBody(pageKey, envelope.body))).toBe("dear diary");
    expect(PageLockEnvelope.parse(envelope)).toEqual(envelope);
  });

  it("still opens a page locked by the first version", async () => {
    const envelope = PageLockEnvelope.parse(FIRST_VERSION);
    const pageKey = await openLock({ pageId, password, key: envelope.key });
    expect(read(await openBody(pageKey, envelope.body))).toBe("a locked page of Ada");
  });

  it("refuses a wrong password", async () => {
    const { envelope } = await lock();
    await expect(openLock({ pageId, password: "incorrect", key: envelope.key })).rejects.toMatchObject({ kind: "wrong-password" });
  });

  it("refuses a changed key, nonce, ciphertext or schema version", async () => {
    const { envelope, pageKey } = await lock();
    const { key, body } = envelope;
    await expect(openLock({ pageId, password, key: { ...key, wrappedKey: flip(key.wrappedKey) } })).rejects.toMatchObject({ kind: "wrong-password" });
    await expect(openBody(pageKey, { ...body, ciphertext: flip(body.ciphertext) })).rejects.toMatchObject({ kind: "damaged" });
    await expect(openBody(pageKey, { ...body, nonce: flip(body.nonce) })).rejects.toMatchObject({ kind: "damaged" });
    await expect(openBody(pageKey, { ...body, ciphertext: "not base64" })).rejects.toMatchObject({ kind: "damaged" });
    await expect(openBody(pageKey, { ...body, schemaVersion: body.schemaVersion + 1 })).rejects.toMatchObject({ kind: "damaged" });
  });

  it("refuses the ciphertext of another page, and of another lock of the same page", async () => {
    const other = "01950000-0000-7000-8000-000000000031";
    const { envelope, pageKey } = await lock();
    await expect(openLock({ pageId: other, password, key: envelope.key })).rejects.toMatchObject({ kind: "wrong-password" });
    await expect(openBody({ ...pageKey, pageId: other }, envelope.body)).rejects.toMatchObject({ kind: "damaged" });
    await expect(openBody(pageKey, (await lock()).envelope.body)).rejects.toMatchObject({ kind: "damaged" });
  });

  it("refuses a derivation weaker than its own", async () => {
    const { envelope } = await lock();
    const key = { ...envelope.key, kdf: { ...envelope.key.kdf, iterations: 10_000 } };
    await expect(openLock({ pageId, password, key })).rejects.toMatchObject({ kind: "unsupported" });
    await expect(changePassword({ pageId, password, newPassword: "next", key })).rejects.toMatchObject({ kind: "unsupported" });
  });

  it("changes the password without touching the body", async () => {
    const { envelope } = await lock();
    const key = await changePassword({ pageId, password, newPassword: "a new one", key: envelope.key });
    expect(key.keyId).toBe(envelope.key.keyId);
    expect(key.kdf.salt).not.toBe(envelope.key.kdf.salt);
    await expect(openLock({ pageId, password, key })).rejects.toMatchObject({ kind: "wrong-password" });
    expect(read(await openBody(await openLock({ pageId, password: "a new one", key }), envelope.body))).toBe("dear diary");
    await expect(changePassword({ pageId, password: "incorrect", newPassword: "x", key: envelope.key })).rejects.toMatchObject({ kind: "wrong-password" });
  });

  it("proves an open lock with a secret of its own, the same after a password change and no key of a part", async () => {
    const { envelope, pageKey } = await lock();
    const secret = await writeSecretOf(pageKey);
    expect(PageLockWriteSecret.parse(secret)).toBe(secret);
    const key = await changePassword({ pageId, password, newPassword: "a new one", key: envelope.key });
    expect(await writeSecretOf(await openLock({ pageId, password: "a new one", key }))).toBe(secret);
    expect(await writeSecretOf((await lock()).pageKey)).not.toBe(secret);
    const asKey = await crypto.subtle.importKey("raw", fromBase64(secret), "AES-GCM", false, ["decrypt"]);
    const params = { name: "AES-GCM", iv: fromBase64(envelope.body.nonce), additionalData: text(pageLockBodyData(pageKey, 5)) as Uint8Array<ArrayBuffer> };
    await expect(crypto.subtle.decrypt(params, asKey, fromBase64(envelope.body.ciphertext))).rejects.toThrow();
  });

  it("uses a new nonce for every save and keeps the key out of reach", async () => {
    const { pageKey } = await lock();
    const body = { state: text("same"), schemaVersion: 5 };
    const [one, two] = await Promise.all([sealBody(pageKey, body), sealBody(pageKey, body)]);
    expect(one.nonce).not.toBe(two.nonce);
    expect(one.ciphertext).not.toBe(two.ciphertext);
    expect(pageKey.root.extractable).toBe(false);
  });

  it("survives a body larger than the argument limit of a function call", async () => {
    const { pageKey } = await lock();
    const state = new Uint8Array(700_001).map((_, i) => i % 251);
    expect(await openBody(pageKey, await sealBody(pageKey, { state, schemaVersion: 5 }))).toEqual(state);
  });
});
