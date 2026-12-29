import {
  Passkey,
  type PasskeyAssertion,
  type PasskeyChange,
  PasskeyCreationOptions,
  type PasskeyId,
  PasskeyList,
  PasskeyRequestOptions,
  type UserId,
} from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../../../common/api/index.ts";
import { askForPasskey, createPasskey } from "../../../../common/webauthn/passkey.ts";

const PATH = "/api/v1/me/passkeys";
const EmptyResponse: ResponseSchema<void> = { parse: () => undefined };

export interface PasskeysContext {
  account: number;
  userId: UserId;
}

export interface PasskeysApi {
  list(ctx: PasskeysContext): Promise<readonly Passkey[]>;
  /** Shows the browser's prompt for a passkey the user already has; the answer is good for this one change */
  confirm(ctx: PasskeysContext, change: PasskeyChange): Promise<PasskeyAssertion>;
  startAdd(ctx: PasskeysContext, confirmation?: PasskeyAssertion): Promise<PasskeyCreationOptions>;
  /** Shows the browser's prompt, then stores the new passkey */
  finishAdd(ctx: PasskeysContext, options: PasskeyCreationOptions): Promise<void>;
  rename(ctx: PasskeysContext, id: PasskeyId, name: string): Promise<Passkey>;
  remove(ctx: PasskeysContext, id: PasskeyId, confirmation?: PasskeyAssertion): Promise<void>;
}

export const passkeysApi: PasskeysApi = {
  list: async (ctx) => (await api().client.get(PATH, PasskeyList, ctx)).items,
  confirm: (ctx, change) => askForPasskey(() => api().client.send("POST", `${PATH}/confirm`, { change }, PasskeyRequestOptions, ctx)),
  startAdd: (ctx, confirmation) => api().client.send("POST", `${PATH}/options`, { confirmation }, PasskeyCreationOptions, ctx),
  finishAdd: async (ctx, options) => {
    const response = await createPasskey(async () => options);
    await api().client.send("POST", PATH, { response }, EmptyResponse, ctx);
  },
  rename: (ctx, id, name) => api().client.send("PATCH", `${PATH}/${id}`, { name }, Passkey, ctx),
  remove: (ctx, id, confirmation) => api().client.send("DELETE", `${PATH}/${id}`, { confirmation }, EmptyResponse, ctx),
};
