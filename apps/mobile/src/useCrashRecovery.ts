import { useRef, useState } from "react";

/** A page that stops twice within this time is not reopened again without asking. */
const CRASH_WINDOW_MS = 30_000;

/**
 * Reopens the page after its process dies. Android cannot reuse a web view in that state, so `key`
 * changes to put a new one in its place, on the page that was open.
 */
export function useCrashRecovery(firstUrl: string) {
  const [view, setView] = useState({ key: 0, url: firstUrl, stopped: false });
  const lastCrash = useRef(-Infinity);

  function reopen(url: string): void {
    setView(({ key }) => ({ key: key + 1, url, stopped: false }));
  }

  function onCrash(url: string): void {
    const again = Date.now() - lastCrash.current < CRASH_WINDOW_MS;
    lastCrash.current = Date.now();
    if (again) setView((current) => ({ ...current, stopped: true }));
    else reopen(url);
  }

  return { view, reopen, onCrash };
}
