import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useState } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { parseAddress } from "./address.ts";
import { ServerScreen } from "./ServerScreen.tsx";
import { WorkspaceScreen } from "./WorkspaceScreen.tsx";

const SERVER_KEY = "qotion:v1:server";
void SplashScreen.preventAutoHideAsync();

async function loadServer(): Promise<string | null> {
  const parsed = parseAddress((await AsyncStorage.getItem(SERVER_KEY).catch(() => null)) ?? "", __DEV__);
  return parsed.ok ? parsed.origin : null;
}

export function App() {
  const [ready, setReady] = useState(false);
  const [server, setServer] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
    void loadServer().then((saved) => {
      setServer(saved);
      setReady(true);
      void SplashScreen.hideAsync();
    });
  }, []);

  function connect(origin: string): void {
    void AsyncStorage.setItem(SERVER_KEY, origin).catch(() => undefined);
    setServer(origin);
    setChoosing(false);
  }

  if (!ready) return null;
  return (
    <SafeAreaProvider>
      {server === null || choosing ? (
        <ServerScreen initial={server ?? ""} onConnect={connect} onCancel={server === null ? undefined : () => setChoosing(false)} />
      ) : (
        <WorkspaceScreen key={server} origin={server} onChangeServer={() => setChoosing(true)} />
      )}
    </SafeAreaProvider>
  );
}
