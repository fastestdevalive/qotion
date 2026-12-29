import type { PasskeyCreationOptions } from "@tn/core/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPasskey } from "./passkey.ts";

const OPTIONS: PasskeyCreationOptions = {
  rp: { id: "notes.example.com", name: "Qotion" },
  user: { id: "dXNlcg", name: "ada@example.com", displayName: "Ada" },
  challenge: "Y2hhbGxlbmdl",
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
};

beforeEach(() => {
  vi.stubGlobal("PublicKeyCredential", class {});
  const create = () => Promise.reject(new DOMException("", "UnknownError"));
  vi.stubGlobal("navigator", { credentials: { create } });
});
afterEach(() => vi.unstubAllGlobals());

test("an unclear failure says that a phone sharing the passwords may have the passkey already", async () => {
  const excludeCredentials = [{ type: "public-key" as const, id: "b2xk" }];
  await expect(createPasskey(async () => ({ ...OPTIONS, excludeCredentials }))).rejects.toThrow("may already have your passkey");
});

test.each([undefined, []])("the first passkey fails without that hint", async (excludeCredentials) => {
  const failed = createPasskey(async () => ({ ...OPTIONS, ...(excludeCredentials === undefined ? {} : { excludeCredentials }) }));
  await expect(failed).rejects.toThrow("Your device couldn't create the passkey. Please try again.");
});
