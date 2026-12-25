import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { parseAddress } from "./address.ts";
import { destinationOf, isSignInPage } from "./navigation.ts";
import { downloadScript, isDarkColor, parsePageMessage, redeemScript, safeFileName } from "./page.ts";

const ORIGIN = "https://notes.example.com";
const originOf = (text: string): string | null => {
  const parsed = parseAddress(text, false);
  return parsed.ok ? parsed.origin : null;
};

test("an address becomes an origin", () => {
  assert.equal(originOf(" notes.example.com "), ORIGIN);
  assert.equal(originOf("https://Notes.Example.com/u/0/w/home?x=1"), ORIGIN);
  assert.equal(originOf("my-pc.tail1.ts.net:8443"), "https://my-pc.tail1.ts.net:8443");
  assert.equal(originOf("localhost:3000"), "http://localhost:3000");
});

test("addresses that cannot work are refused", () => {
  for (const text of ["", "http://notes.example.com", "http://192.168.1.4:3000", "ftp://x.example", "https://a:b@x.example", "https://", "javascript://x"]) {
    assert.equal(originOf(text), null, text);
  }
});

test("development also accepts plain http on the home network", () => {
  assert.deepEqual(parseAddress("http://192.168.1.4:4320", true), { ok: true, origin: "http://192.168.1.4:4320" });
  for (const text of ["http://notes.example.com", "http://8.8.8.8", "http://192.168.1.4.evil.example", "http://172.32.0.1"]) {
    assert.equal(parseAddress(text, true).ok, false, text);
  }
});

test("only the chosen server loads inside the app", () => {
  const kind = (url: string): string => destinationOf(url, ORIGIN, `${ORIGIN}/`).kind;
  assert.equal(kind(`${ORIGIN}/u/0/w/home`), "app");
  assert.equal(kind("https://example.org/"), "browser");
  assert.equal(kind("https://notes.example.com.evil.example/"), "browser");
  assert.equal(kind("https://notes.example.com@evil.example/"), "browser");
  assert.equal(kind("http://notes.example.com/"), "browser");
  assert.equal(kind("mailto:ada@example.com"), "system");
  for (const url of ["javascript:alert(1)", "intent://x#Intent;end", "file:///etc/hosts", "nonsense"]) assert.equal(kind(url), "blocked", url);
});

test("Google sign-in moves to the browser and keeps the page to return to", () => {
  const google = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x";
  const next = (page: string) => destinationOf(google, ORIGIN, `${ORIGIN}${page}`);
  assert.deepEqual(next("/sign-in"), { kind: "google", next: "/" });
  assert.deepEqual(next("/sign-in?next=%2Fu%2F0%2Fw%2Fhome"), { kind: "google", next: "/u/0/w/home" });
  assert.deepEqual(next("/sign-in?next=%2F%2Fevil.example"), { kind: "google", next: "/" });
});

test("the sign-in page is recognised only on this server", () => {
  assert.equal(isSignInPage(`${ORIGIN}/sign-in?next=/`, ORIGIN), true);
  assert.equal(isSignInPage(`${ORIGIN}/u/0/w/home`, ORIGIN), false);
});

test("unknown or malformed page messages are ignored", () => {
  assert.deepEqual(parsePageMessage('{"type":"change-server"}'), { type: "change-server" });
  assert.deepEqual(parsePageMessage('{"type":"theme","color":"#191919"}'), { type: "theme", color: "#191919" });
  for (const raw of ["", "null", "[]", '{"type":"theme","color":"red"}', '{"type":"file","name":1}', '{"type":"other"}']) {
    assert.equal(parsePageMessage(raw), null, raw);
  }
});

test("the code is traded in the page, then sign-in finishes", async () => {
  const sent: unknown[] = [];
  const calls: { url: string; body: unknown }[] = [];
  const replaced: string[] = [];
  const next = '/a"+alert(1)+"</script>';
  runInNewContext(redeemScript({ code: "c", codeVerifier: "v", next }), {
    window: { ReactNativeWebView: { postMessage: (m: string) => sent.push(JSON.parse(m)) } },
    location: { replace: (url: string) => replaced.push(url) },
    fetch: async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true };
    },
    encodeURIComponent,
    JSON,
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(calls, [{ url: "/api/v1/accounts/app", body: { code: "c", codeVerifier: "v" } }]);
  assert.deepEqual(sent, [{ type: "signed-in" }]);
  assert.deepEqual(replaced, [`/sign-in/done?next=${encodeURIComponent(next)}`]);
});

test("a download keeps its name, and the name is safe on disk", async () => {
  const sent: unknown[] = [];
  runInNewContext(downloadScript(`${ORIGIN}/api/v1/files/1`), {
    window: { ReactNativeWebView: { postMessage: (m: string) => sent.push(JSON.parse(m)) } },
    fetch: async () => ({
      ok: true,
      headers: { get: () => `attachment; filename="r.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf` },
      blob: async () => "blob",
    }),
    FileReader: class {
      result = "data:application/pdf;base64,QUJD";
      onload = (): void => undefined;
      readAsDataURL(): void {
        this.onload();
      }
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(sent, [{ type: "file", name: "résumé.pdf", base64: "QUJD" }]);
  assert.equal(safeFileName("../../etc/passwd"), "_.._etc_passwd");
  assert.equal(safeFileName("..."), "file");
});

test("status bar contrast follows the page colour", () => {
  assert.equal(isDarkColor("#191919"), true);
  assert.equal(isDarkColor("#ffffff"), false);
});
