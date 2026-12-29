import { useSyncExternalStore } from "react";
import { passkeysStore, type PasskeysState } from "./store.ts";

// Selectors must return stable references or useSyncExternalStore loops.
export function usePasskeysStore<T>(select: (state: PasskeysState) => T): T {
  return useSyncExternalStore(passkeysStore.subscribe, () => select(passkeysStore.getState()));
}
