import { createElement } from "react";
import type { RouteEntry } from "../../common/routing/index.ts";
import { AppSignIn } from "./AppSignIn.tsx";
import { RootRedirect } from "./RootRedirect.tsx";
import { SignInDone } from "./SignInDone.tsx";
import { SignInView } from "./SignInView.tsx";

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
    id: "account.app-sign-in",
    pattern: "/app-sign-in",
    render: () => createElement(AppSignIn),
  },
  {
    id: "account.root",
    pattern: "/",
    render: () => createElement(RootRedirect),
  },
];
