import { z } from "zod";

// The Qotion phone app (apps/mobile) shows this web app in a web view and adds this bridge to the page.
const Bridge = z.object({ postMessage: z.custom<(message: string) => void>((v) => typeof v === "function") });

/** Opens the phone app's screen for choosing a Qotion server; null in a browser. */
export function changeServerInPhoneApp(): (() => void) | null {
  const bridge: unknown = Reflect.get(window, "ReactNativeWebView");
  if (!Bridge.safeParse(bridge).success) return null;
  // Called on the bridge itself: a detached native method would lose its receiver.
  return () => Bridge.parse(bridge).postMessage.call(bridge, JSON.stringify({ type: "change-server" }));
}
