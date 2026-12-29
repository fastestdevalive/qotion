import { useEffect, useState, type ReactElement } from "react";
import { Link, useLocation } from "../../common/routing/index.ts";
import { verifyEmail } from "./api.ts";
import { SignInCard } from "./SignInCard.tsx";
import "./SignIn.css";

type VerifyState = "loading" | "ok" | "error";

const inflightVerifications = new Map<string, Promise<void>>();

function verifyEmailOnce(token: string): Promise<void> {
  const existing = inflightVerifications.get(token);
  if (existing !== undefined) return existing;
  const p = verifyEmail(token);
  inflightVerifications.set(token, p);
  return p;
}

export function VerifyEmailView(): ReactElement {
  const location = useLocation();
  const [token] = useState(() => new URLSearchParams(location.search).get("token") ?? "");
  const [state, setState] = useState<VerifyState>(token === "" ? "error" : "loading");

  useEffect(() => {
    if (token === "") return;
    if (window.location.search.includes("token=")) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
    let active = true;
    verifyEmailOnce(token).then(
      () => { if (active) setState("ok"); },
      () => { if (active) setState("error"); },
    );
    return () => { active = false; };
  }, [token]);

  if (state === "loading") {
    return (
      <main className="sign-in__status" role="status">
        <p>Verifying your email…</p>
      </main>
    );
  }
  if (state === "ok") {
    return (
      <SignInCard title="Email verified" subtitle="Your email address is now verified. You can accept email invitations and receive notifications.">
        <p className="sign-in__foot">
          <Link to="/" className="sign-in__link">Continue to Qotion</Link>
        </p>
      </SignInCard>
    );
  }
  return (
    <SignInCard title="Verification link invalid" subtitle="This link may have expired or already been used.">
      <p className="sign-in__foot">
        <Link to="/" className="sign-in__link">Go to Qotion</Link>
      </p>
    </SignInCard>
  );
}
