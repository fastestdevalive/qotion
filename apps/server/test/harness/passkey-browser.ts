import {
  AccountsResponse,
  ApiError,
  PasskeyCreationOptions,
  PasskeyId,
  PasskeyList,
  PasskeyRequestOptions,
  type DeviceAccount,
  type PasskeyAssertion,
  type PasskeyAttestation,
  type PasskeyChange,
  type SetupAccount,
} from "@tn/core/contracts";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import { createJar, type Jar } from "../../src/infra/auth/test-jar.ts";
import { nextIp } from "./oauth-flow.ts";
import { createTestPasskey, type CeremonyOverrides, type TestPasskey } from "./passkey.ts";

export const ADA: SetupAccount = { name: "Ada Lovelace", email: "ada@example.com" };

export interface TestBrowser {
  jar: Jar;
  newPasskey(credentialId?: Buffer): TestPasskey;
  /** `as`: the signed-in account to pin the request to */
  send(request: `${"GET" | "POST" | "PATCH" | "DELETE"} ${string}`, body?: unknown, as?: DeviceAccount): Promise<LightMyRequestResponse>;
  accounts(): Promise<DeviceAccount[]>;
  signIn(passkey: TestPasskey, overrides?: CeremonyOverrides): Promise<LightMyRequestResponse>;
  startSetup(token: string, account?: SetupAccount): Promise<LightMyRequestResponse>;
  finishSetup(token: string, response: PasskeyAttestation, account?: SetupAccount): Promise<LightMyRequestResponse>;
  setup(token: string, passkey: TestPasskey, account?: SetupAccount): Promise<LightMyRequestResponse>;
  /** `confirmWith`: a passkey the account already has; without one the request says nothing about confirming */
  addPasskey(as: DeviceAccount, passkey: TestPasskey, confirmWith?: TestPasskey): Promise<LightMyRequestResponse>;
  removePasskey(as: DeviceAccount, id: string | undefined, confirmWith?: TestPasskey): Promise<LightMyRequestResponse>;
  /** Signs the challenge for one change, without making the change */
  confirm(as: DeviceAccount, change: PasskeyChange, passkey: Pick<TestPasskey, "get">): Promise<PasskeyAssertion>;
}

export function createTestBrowser(app: FastifyInstance, origin: string, jar: Jar = createJar()): TestBrowser {
  const browser: TestBrowser = {
    jar,
    newPasskey: (credentialId) => createTestPasskey({ origin, rpId: new URL(origin).hostname }, credentialId),
    async send(request, body = {}, as) {
      const [method, url] = request.split(" ") as ["GET" | "POST" | "PATCH" | "DELETE", string];
      const res = await app.inject({
        method,
        url,
        remoteAddress: nextIp(),
        headers: {
          host: new URL(origin).host,
          cookie: jar.header(),
          ...(as === undefined ? {} : { "x-tn-account": String(as.index), "x-tn-user": as.userId }),
          ...(method === "GET" ? {} : { origin, "content-type": "application/json" }),
        },
        ...(method === "GET" ? {} : { payload: JSON.stringify(body) }),
      });
      const headers = new Headers();
      for (const line of [res.headers["set-cookie"] ?? []].flat()) headers.append("set-cookie", line);
      jar.absorb(new Response(null, { headers }));
      return res;
    },
    accounts: async () => AccountsResponse.parse((await browser.send("GET /api/v1/accounts")).json()).accounts,
    async signIn(passkey, overrides) {
      const start = await browser.send("POST /api/v1/accounts/passkey/options");
      const { challenge } = PasskeyRequestOptions.parse(start.json());
      return browser.send("POST /api/v1/accounts/passkey", { response: passkey.get(challenge, overrides) });
    },
    startSetup: (token, account) => browser.send("POST /api/v1/setup/options", { token, account }),
    finishSetup: (token, response, account) => browser.send("POST /api/v1/setup", { token, account, response }),
    async setup(token, passkey, account) {
      const start = await browser.startSetup(token, account);
      if (start.statusCode !== 200) return start;
      return browser.finishSetup(token, passkey.create(challengeOf(start)), account);
    },
    async addPasskey(as, passkey, confirmWith) {
      const confirmation = confirmWith && (await browser.confirm(as, { action: "add" }, confirmWith));
      const start = await browser.send("POST /api/v1/me/passkeys/options", { confirmation }, as);
      if (start.statusCode !== 200) return start;
      return browser.send("POST /api/v1/me/passkeys", { response: passkey.create(challengeOf(start)) }, as);
    },
    async removePasskey(as, id, confirmWith) {
      const confirmation = confirmWith && (await browser.confirm(as, { action: "remove", passkeyId: PasskeyId.parse(id) }, confirmWith));
      return browser.send(`DELETE /api/v1/me/passkeys/${id}`, { confirmation }, as);
    },
    async confirm(as, change, passkey) {
      const start = await browser.send("POST /api/v1/me/passkeys/confirm", { change }, as);
      expect(start.statusCode).toBe(200);
      return passkey.get(PasskeyRequestOptions.parse(start.json()).challenge);
    },
  };
  return browser;
}

export async function passkeyIds(browser: TestBrowser, as: DeviceAccount): Promise<string[]> {
  return PasskeyList.parse((await browser.send("GET /api/v1/me/passkeys", undefined, as)).json()).items.map((p) => p.id);
}

export function challengeOf(res: LightMyRequestResponse): string {
  expect(res.statusCode).toBe(200);
  return PasskeyCreationOptions.parse(res.json()).challenge;
}

export function errorCodeOf(res: LightMyRequestResponse): string {
  return ApiError.parse(res.json()).error.code;
}

export function tokenOf(link: string | null): string {
  if (link === null) throw new Error("expected a setup link");
  return new URL(link).hash.slice(1);
}
