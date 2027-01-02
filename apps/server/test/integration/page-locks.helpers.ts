import { createHash, randomBytes, randomUUID } from "node:crypto";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { DOC_FRAGMENT, DOC_SCHEMA_VERSION, PageLockSource, PageLockState, type PageLockEnvelope, type PageLockBody } from "@tn/core/contracts";
import type pg from "pg";
import WebSocket from "ws";
import * as Y from "yjs";
import { blocksToYDoc } from "../../src/modules/content/index.ts";
import { buildTestApp } from "../harness/app.ts";
import { startTestServer, type TestServer } from "../harness/server.ts";
import { apiJson, authHeaders, seedMemberInto, seedSharedWorkspace, testSignIn, type UserSession } from "./databases.helpers.ts";

type Blocks = Parameters<typeof blocksToYDoc>[0];

export type LockServer = { server: TestServer; owner: UserSession; member: UserSession };

/** The whole app with Ada, who owns the workspace, and Bea, a plain member of its team */
export async function startLockServer(env: Record<string, string> = {}): Promise<LockServer> {
  const before = globalThis.__TN_TEST_ROUTES__;
  globalThis.__TN_TEST_ROUTES__ = true;
  const app = await buildTestApp({ full: { env: { TEST_AUTH: "1", MAILER: "memory", ...env } } }).finally(() => {
    globalThis.__TN_TEST_ROUTES__ = before;
  });
  const ada = await testSignIn(app, `lock-ada-${randomUUID()}@test.local`, "Ada");
  const email = `lock-bea-${randomUUID()}@test.local`;
  const bea = await testSignIn(app, email, "Bea");
  const server = await startTestServer(app);
  const owner = await seedSharedWorkspace(ada.userId, ada.cookie);
  return { server, owner, member: await seedMemberInto(server, owner, { ...bea, email }) };
}

/** What a browser would have encrypted; the server cannot tell the difference */
export const sealedBody = (): PageLockBody => ({
  schemaVersion: DOC_SCHEMA_VERSION,
  nonce: randomBytes(12).toString("base64"),
  ciphertext: randomBytes(200).toString("base64"),
});

export const envelope = (keyId: string = randomUUID()): PageLockEnvelope => ({
  v: 1,
  key: {
    v: 1,
    keyId,
    kdf: { name: "PBKDF2-SHA-256", iterations: 600_000, salt: randomBytes(16).toString("base64") },
    cipher: "AES-256-GCM",
    nonce: randomBytes(12).toString("base64"),
    wrappedKey: randomBytes(48).toString("base64"),
  },
  body: sealedBody(),
});

/** What a browser would have made from the data key of this lock */
export const secretOf = (keyId: string): string => createHash("sha256").update(keyId).digest("base64");

/** The part of a lock request that is not about the body it replaces */
export function sealedLock(sealed: PageLockEnvelope = envelope()) {
  return { envelope: sealed, writeSecret: secretOf(sealed.key.keyId) };
}

export function lockApi(server: TestServer, user: UserSession, pageId: string) {
  const path = `/api/v1/workspaces/${user.workspaceId}/pages/${pageId}`;
  const call = (method: string, suffix: string, body?: unknown) =>
    apiJson<{ error?: { code: string }; revision?: number }>(server, { method, path: `${path}${suffix}`, headers: authHeaders(user, server.origin), body });
  return {
    call,
    async source() {
      const res = await call("GET", "/lock/source");
      return PageLockSource.parse(res.data);
    },
    async state() {
      return PageLockState.parse((await call("GET", "/lock")).data);
    },
    /** Locks the page as it is now */
    async lock(sealed: PageLockEnvelope = envelope()) {
      const { base } = await this.source();
      return { envelope: sealed, res: await call("POST", "/lock", { base, ...sealedLock(sealed) }) };
    },
  };
}

export type CollabClient = { doc: Y.Doc; provider: HocuspocusProvider; denied: Promise<string>; close(): void };

/** A browser tab with the page open; `doc` may already hold what an offline tab kept */
export async function openTab(server: TestServer, user: UserSession, o: { pageId: string; doc?: Y.Doc }): Promise<CollabClient> {
  const query = new URLSearchParams({ account: "0", user: user.userId, editorSchemaVersion: String(DOC_SCHEMA_VERSION) });
  class CookieWs extends WebSocket {
    constructor(address: string | URL) {
      super(address, { headers: { cookie: user.cookie, origin: server.origin } });
    }
  }
  const socket = new HocuspocusProviderWebsocket({ url: `${server.wsUrl}/collab?${query}`, WebSocketPolyfill: CookieWs, maxAttempts: 1 });
  const doc = o.doc ?? new Y.Doc();
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => (settle = resolve));
  let deny: (reason: string) => void = () => undefined;
  const denied = new Promise<string>((resolve) => (deny = resolve));
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: o.pageId,
    document: doc,
    token: "none",
    awareness: null,
    onSynced: () => settle(),
    onAuthenticationFailed: ({ reason }) => {
      deny(reason);
      settle();
    },
  });
  provider.attach();
  await settled;
  const close = (): void => {
    provider.destroy();
    socket.destroy();
  };
  return { doc, provider, denied, close };
}

/** Adds `blocks` at the end of the tab's document */
export function type(tab: Pick<CollabClient, "doc">, blocks: Blocks): void {
  const group = tab.doc.getXmlFragment(DOC_FRAGMENT).get(0);
  const source = blocksToYDoc(blocks).getXmlFragment(DOC_FRAGMENT).get(0);
  if (!(group instanceof Y.XmlElement) || !(source instanceof Y.XmlElement)) throw new Error("no root block group");
  group.insert(group.length, source.toArray().flatMap((node) => (node instanceof Y.XmlElement ? [node.clone()] : [])));
}

export type Declared = { file: { id: string }; upload: { url: string; headers: Record<string, string> }; error?: { code: string } };

/** The three requests of an upload, apart, so that a page can be locked in between */
export function uploads(server: TestServer, user: UserSession) {
  const path = `/api/v1/workspaces/${user.workspaceId}/files`;
  const headers = authHeaders(user, server.origin);
  const declare = (o: { pageId: string; name: string; bytes: Buffer; cover?: boolean }) =>
    apiJson<Declared>(server, { method: "POST", path, headers, body: { pageId: o.pageId, name: o.name, mime: "text/plain", size: o.bytes.length, cover: o.cover } });
  const put = async ({ upload }: Declared, bytes: Buffer): Promise<number> => {
    const init = { method: "PUT", headers: { ...upload.headers, cookie: user.cookie, origin: server.origin }, body: new Uint8Array(bytes) };
    return (await fetch(`${server.url}${upload.url}`, init)).status;
  };
  const complete = (fileId: string) => apiJson<{ error?: { code: string } }>(server, { method: "POST", path: `${path}/${fileId}/complete`, headers, body: {} });
  return {
    declare,
    put,
    complete,
    async upload(o: Parameters<typeof declare>[0]): Promise<string> {
      const { data } = await declare(o);
      await put(data, o.bytes);
      const done = await complete(data.file.id);
      if (done.status !== 200) throw new Error(`upload failed: ${JSON.stringify(done.data)}`);
      return data.file.id;
    },
  };
}

type Column = { table_schema: string; table_name: string; column_name: string };

/** Every column of every table of the app and of pg-boss that holds `marker`, as text, as bytes or as base64 */
export async function columnsWith(pool: pg.Pool, marker: string): Promise<string[]> {
  const { rows: columns } = await pool.query<Column>(
    `SELECT c.table_schema, c.table_name, c.column_name FROM information_schema.columns c
     JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema IN ('public', 'pgboss') AND t.table_type = 'BASE TABLE'`,
  );
  const bytes = Buffer.from(marker);
  // Base64 of a text depends on where in a group of three bytes it starts; the ends of each form are cut off
  const encoded = [0, 1, 2].map((pad) => Buffer.concat([Buffer.alloc(pad), bytes]).toString("base64").slice(4, -4));
  const needles = [marker, bytes.toString("hex"), ...encoded];
  const found: string[] = [];
  for (const { table_schema, table_name, column_name } of columns) {
    const { rows } = await pool.query<{ hit: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM "${table_schema}"."${table_name}" WHERE "${column_name}"::text ILIKE ANY ($1)) AS hit`,
      [needles.map((needle) => `%${needle}%`)],
    );
    if (rows[0]?.hit === true) found.push(`${table_schema}.${table_name}.${column_name}`);
  }
  return found.sort();
}
