import type { SetupAccount, SetupLinkInfo } from "@tn/core/contracts";
import { useEffect, useState } from "react";
import { ApiError } from "../../common/api/index.ts";
import { navigate } from "../../common/routing/index.ts";
import { finishPasswordSetup } from "./api.ts";
import { finishSetup, readSetupLink } from "./passkeyApi.ts";
import { openNewSession, signInErrorText } from "./useSignIn.ts";

export type SetupLinkState =
  | { status: "loading" }
  | { status: "invalid" }
  | { status: "error"; message: string }
  | { status: "ready"; user: SetupLinkInfo["user"] };

export interface Setup {
  link: SetupLinkState;
  submitting: boolean;
  submitError: string | null;
  submit(account?: SetupAccount): Promise<void>;
  submitPassword(password: string, account?: SetupAccount): Promise<void>;
}

const readHash = (): string => window.location.hash.slice(1);
const isInvalidLink = (err: unknown): boolean =>
  err instanceof ApiError && ["SETUP_LINK_INVALID", "VALIDATION_FAILED", "NOT_FOUND"].includes(err.code);

/** Takes the token out of the address bar, so it is not kept in the browser's history */
function useSetupToken(): string {
  const [token, setToken] = useState(readHash);
  useEffect(() => {
    const take = (): void => {
      const next = readHash();
      if (next === "") return;
      setToken(next);
      window.history.replaceState(window.history.state, "", window.location.pathname);
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  return token;
}

export function useSetup(): Setup {
  const token = useSetupToken();
  const [read, setRead] = useState<{ token: string; link: SetupLinkState } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (token === "") return;
    let cancelled = false;
    readSetupLink(token)
      .then(({ user }): SetupLinkState => ({ status: "ready", user }))
      .catch((err: unknown): SetupLinkState =>
        isInvalidLink(err) ? { status: "invalid" } : { status: "error", message: signInErrorText(err) },
      )
      .then((link) => {
        if (!cancelled) setRead({ token, link });
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function submit(account?: SetupAccount): Promise<void> {
    setSubmitError(null);
    setSubmitting(true);
    try {
      await finishSetup({ token, ...(account === undefined ? {} : { account }) });
      await openNewSession(null, account !== undefined);
    } catch (err) {
      if (err instanceof ApiError && err.code === "SETUP_LINK_INVALID") setRead({ token, link: { status: "invalid" } });
      setSubmitError(signInErrorText(err));
      setSubmitting(false);
    }
  }

  async function submitPassword(password: string, account?: SetupAccount): Promise<void> {
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await finishPasswordSetup({ token, password, ...(account === undefined ? {} : { account }) });
      if (res.twoFactorRequired) {
        navigate("/sign-in?two_factor=1", { replace: true });
        return;
      }
      await openNewSession(null, account !== undefined);
    } catch (err) {
      if (err instanceof ApiError && err.code === "SETUP_LINK_INVALID") setRead({ token, link: { status: "invalid" } });
      setSubmitError(signInErrorText(err));
      setSubmitting(false);
    }
  }

  const link: SetupLinkState = token === "" ? { status: "invalid" } : read?.token === token ? read.link : { status: "loading" };
  return { link, submitting, submitError, submit, submitPassword };
}
