import { PasskeyCreationOptions, PasskeyRequestOptions, SetupLinkInfo, type SetupAccount } from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../common/api/index.ts";
import { askForPasskey, createPasskey } from "../../common/webauthn/passkey.ts";

const EmptyResponse: ResponseSchema<void> = { parse: () => undefined };

export async function signInWithPasskey(): Promise<void> {
  const response = await askForPasskey(() => api().client.sendUnpinned("POST", "/api/v1/accounts/passkey/options", {}, PasskeyRequestOptions));
  await api().client.sendUnpinned("POST", "/api/v1/accounts/passkey", { response }, EmptyResponse);
}

export function readSetupLink(token: string): Promise<SetupLinkInfo> {
  return api().client.sendUnpinned("POST", "/api/v1/setup/link", { token }, SetupLinkInfo);
}

/** Creates the passkey of a setup link and signs in; `account` only for the link of the first account */
export async function finishSetup(input: { token: string; account?: SetupAccount }): Promise<void> {
  const response = await createPasskey(() => api().client.sendUnpinned("POST", "/api/v1/setup/options", input, PasskeyCreationOptions));
  await api().client.sendUnpinned("POST", "/api/v1/setup", { ...input, response }, EmptyResponse);
}
