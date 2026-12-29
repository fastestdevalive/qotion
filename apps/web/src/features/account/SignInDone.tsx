import { useEffect, type ReactElement } from "react";
import { navigate, useLocation } from "../../common/routing/index.ts";
import { navigateAfterSignIn } from "./next.ts";
import { accountActions } from "./store.ts";
import "./SignIn.css";

export function SignInDone(): ReactElement {
  const location = useLocation();

  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const next = query.get("next");
    const isNew = query.get("new") === "1";

    let cancelled = false;
    void accountActions.finishSignIn({ next, isNew }).then((target) => {
      if (cancelled) return;
      if (target === null) {
        navigate("/sign-in?error=google", { replace: true });
        return;
      }
      navigateAfterSignIn(target);
    });

    return () => {
      cancelled = true;
    };
  }, [location.search]);

  return (
    <main className="sign-in__status">
      <p>Signing you in…</p>
    </main>
  );
}
