import { z } from "zod";
import { PAGE_LOCK_BODY_MAX_CHARS, PageLockBody, PageLockEnvelope, PageLockKey, PageLockWriteSecret } from "../../stored/page-lock.ts";
import { PageSummary } from "./pages.ts";

const KEY_ID = "01950000-0000-7000-8000-0000000000a1";
const NONCE = "AAECAwQFBgcICQoL";

const KEY_EXAMPLE = {
  v: 1 as const,
  keyId: KEY_ID,
  kdf: { name: "PBKDF2-SHA-256" as const, iterations: 600_000, salt: "AAECAwQFBgcICQoLDA0ODw==" },
  cipher: "AES-256-GCM" as const,
  nonce: NONCE,
  wrappedKey: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4v",
};
const SECRET_EXAMPLE = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const BODY_EXAMPLE = { schemaVersion: 5, nonce: NONCE, ciphertext: "AAECAwQFBgcICQoLDA0ODxAREhM=" };
const ENVELOPE_EXAMPLE = { v: 1 as const, key: KEY_EXAMPLE, body: BODY_EXAMPLE };
const PAGE_EXAMPLE = {
  id: "01950000-0000-7000-8000-000000000030",
  workspaceId: "01950000-0000-7000-8000-000000000010",
  teamId: "01950000-0000-7000-8000-000000000020",
  parentType: "team" as const,
  parentPageId: null,
  collectionId: null,
  title: "Roadmap",
  icon: null,
  position: "a0",
  version: 2,
  createdBy: "01950000-0000-7000-8000-000000000001",
  updatedAt: "2026-12-09T11:00:00.000Z",
  trashedAt: null,
  locked: true,
};
const BASE_EXAMPLE = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const Revision = z.number().int().min(1);
const PlainBody = z.string().min(1).max(PAGE_LOCK_BODY_MAX_CHARS);

/** What a page may not hold when it is locked: the server would keep a readable copy, or lose track of it */
export const PageLockBlocker = z
  .enum(["comments", "files", "databases"])
  .meta({ id: "PageLockBlocker", description: "Page content that has to be removed before the page can be locked", examples: ["comments"] });
export type PageLockBlocker = z.infer<typeof PageLockBlocker>;

export const PageLockSource = z
  .object({
    ydoc: z.string(),
    schemaVersion: z.number().int().min(1),
    /** Names this exact body: sent back with the lock, which is refused when the body changed meanwhile */
    base: z.string(),
    // A list of plain strings, so a newer server may name something this client does not know
    blockers: z.array(z.string()),
  })
  .meta({
    id: "PageLockSource",
    description: "The page's current body (base64 Yjs state) to encrypt, and what still forbids the lock",
    examples: [{ ydoc: "AAA=", schemaVersion: 5, base: BASE_EXAMPLE, blockers: [] }],
  });
export type PageLockSource = z.infer<typeof PageLockSource>;

export const LockPageInput = z
  .strictObject({ base: z.string().length(64), envelope: PageLockEnvelope, writeSecret: PageLockWriteSecret })
  .meta({ id: "LockPageInput", description: "Replace the page's body with its encrypted form", examples: [{ base: BASE_EXAMPLE, envelope: ENVELOPE_EXAMPLE, writeSecret: SECRET_EXAMPLE }] });
export type LockPageInput = z.infer<typeof LockPageInput>;

export const PageLockState = z
  .object({ envelope: PageLockEnvelope, revision: Revision })
  .meta({ id: "PageLockState", description: "The encrypted body of a locked page and its revision", examples: [{ envelope: ENVELOPE_EXAMPLE, revision: 1 }] });
export type PageLockState = z.infer<typeof PageLockState>;

export const LockPageResponse = z
  .object({ page: PageSummary, revision: Revision })
  .meta({ id: "LockPageResponse", description: "The locked page and the revision of its encrypted body", examples: [{ page: PAGE_EXAMPLE, revision: 1 }] });
export type LockPageResponse = z.infer<typeof LockPageResponse>;

const On = { keyId: z.uuid(), baseRevision: Revision, writeSecret: PageLockWriteSecret };
const ON_EXAMPLE = { keyId: KEY_ID, baseRevision: 1, writeSecret: SECRET_EXAMPLE };

export const SaveLockedBodyInput = z
  .strictObject({ ...On, body: PageLockBody })
  .meta({ id: "SaveLockedBodyInput", description: "A new encrypted body, made from `baseRevision`", examples: [{ ...ON_EXAMPLE, body: BODY_EXAMPLE }] });
export type SaveLockedBodyInput = z.infer<typeof SaveLockedBodyInput>;

export const ChangeLockKeyInput = z
  .strictObject({ baseRevision: Revision, writeSecret: PageLockWriteSecret, key: PageLockKey })
  .meta({ id: "ChangeLockKeyInput", description: "The same data key wrapped with a new password", examples: [{ baseRevision: 1, writeSecret: SECRET_EXAMPLE, key: KEY_EXAMPLE }] });
export type ChangeLockKeyInput = z.infer<typeof ChangeLockKeyInput>;

export const LockRevisionResponse = z
  .object({ revision: Revision })
  .meta({ id: "LockRevisionResponse", description: "The revision this write made", examples: [{ revision: 2 }] });
export type LockRevisionResponse = z.infer<typeof LockRevisionResponse>;

export const RemovePageLockInput = z
  .strictObject({ ...On, schemaVersion: z.number().int().min(1), ydoc: PlainBody })
  .meta({ id: "RemovePageLockInput", description: "The decrypted body (base64 Yjs state), stored readable again", examples: [{ ...ON_EXAMPLE, schemaVersion: 5, ydoc: "AAA=" }] });
export type RemovePageLockInput = z.infer<typeof RemovePageLockInput>;
