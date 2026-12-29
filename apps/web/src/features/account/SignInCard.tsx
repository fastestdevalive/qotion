import type { ReactElement, ReactNode } from "react";

export function SignInCard({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }): ReactElement {
  return (
    <main className="sign-in">
      <section className="sign-in__card" aria-labelledby="sign-in-title">
        <div className="sign-in__brand">
          <span className="sign-in__logo" aria-hidden="true">
            Q
          </span>
          <span className="sign-in__wordmark">Qotion</span>
        </div>
        <h1 className="sign-in__title" id="sign-in-title">
          {title}
        </h1>
        <p className="sign-in__subtitle">{subtitle}</p>
        {children}
      </section>
    </main>
  );
}
