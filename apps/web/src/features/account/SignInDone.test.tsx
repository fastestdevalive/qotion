// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { navigate } from "../../common/routing/index.ts";
import { setupDom } from "../../test/dom.ts";
import { SignInDone } from "./SignInDone.tsx";
import { accountStore } from "./store.ts";

setupDom();

afterEach(() => {
  vi.restoreAllMocks();
  navigate("/");
});

describe("SignInDone", () => {
  it("resumes OAuth authorize via location.assign after Google sign-in", async () => {
    const authorizePath = "/api/auth/oauth2/authorize?client_id=c1&code_challenge=cc1&sig=s1";
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      assign,
    });
    vi.spyOn(accountStore.actions, "finishSignIn").mockResolvedValue(authorizePath);

    navigate(`/sign-in/done?next=${encodeURIComponent(authorizePath)}`);
    render(<SignInDone />);

    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith(authorizePath);
    });
  });
});
