import { createElement } from "react";
import type { RouteEntry } from "../../common/routing/index.ts";
import { RootRedirect } from "./RootRedirect.tsx";
import { SetupView } from "./SetupView.tsx";
import { SignInDone } from "./SignInDone.tsx";
import { SignInView } from "./SignInView.tsx";
import { VerifyEmailView } from "./VerifyEmailView.tsx";

export const accountRoutes: RouteEntry[] = [
  {
    id: "account.sign-in",
    pattern: "/sign-in",
    render: () => createElement(SignInView),
  },
  {
    id: "account.sign-in-done",
    pattern: "/sign-in/done",
    render: () => createElement(SignInDone),
  },
  {
    id: "account.setup",
    pattern: "/setup",
    render: () => createElement(SetupView),
  },
  {
    id: "account.verify-email",
    pattern: "/verify-email",
    render: () => createElement(VerifyEmailView),
  },
  {
    id: "account.root",
    pattern: "/",
    render: () => createElement(RootRedirect),
  },
];
