import { useSyncExternalStore } from "react";
import { isServerReachable, subscribeReachable } from "../../common/offline/connectivity.ts";

function subscribe(listener: () => void): () => void {
  const unsubscribe = subscribeReachable(listener);
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    unsubscribe();
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export const useOnline = (): boolean => useSyncExternalStore(subscribe, () => navigator.onLine && isServerReachable());
