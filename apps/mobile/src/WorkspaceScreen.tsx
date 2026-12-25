import { StatusBar } from "expo-status-bar";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, BackHandler, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { shareFile } from "./files.ts";
import { destinationOf, isSignInPage } from "./navigation.ts";
import { downloadScript, isDarkColor, parsePageMessage, redeemScript, URL_SUPPORT, WATCH_THEME } from "./page.ts";
import { signInWithBrowser } from "./signIn.ts";
import { usePalette } from "./theme.ts";
import { Unreachable } from "./Unreachable.tsx";
import { useCrashRecovery } from "./useCrashRecovery.ts";
import { useKeyboardVisible } from "./useKeyboardVisible.ts";

const PAGE_SCRIPTS = { injectedJavaScriptBeforeContentLoaded: URL_SUPPORT, injectedJavaScript: WATCH_THEME };
const android = Platform.OS === "android";

interface WorkspaceScreenProps {
  origin: string;
  onChangeServer: () => void;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : "Please try again.");

/** The Qotion server's own phone interface, with sign-in, links, files, theme and back handled by the app. */
export function WorkspaceScreen({ origin, onChangeServer }: WorkspaceScreenProps) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const web = useRef<WebView<object>>(null);
  const canGoBack = useRef(false);
  const signingIn = useRef(false);
  const [pageUrl, setPageUrl] = useState(`${origin}/`);
  const [pageColor, setPageColor] = useState<string | null>(null);
  const { view, reopen, onCrash } = useCrashRecovery(`${origin}/`);
  const color = pageColor ?? palette.background;

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!canGoBack.current) return false;
      web.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, []);

  async function signIn(next: string): Promise<void> {
    if (signingIn.current) return;
    signingIn.current = true;
    try {
      const result = await signInWithBrowser(origin);
      // Without a code, reload: the page's own button is still waiting for Google.
      if (result === null) web.current?.reload();
      else web.current?.injectJavaScript(redeemScript({ ...result, next }));
    } catch (err) {
      web.current?.reload();
      Alert.alert("Couldn't sign in", messageOf(err));
    } finally {
      signingIn.current = false;
    }
  }

  /** Returns whether the web view itself should load the URL. */
  function route(url: string): boolean {
    const to = destinationOf(url, origin, pageUrl);
    if (to.kind === "app") return true;
    if (to.kind === "google") void signIn(to.next);
    if (to.kind === "browser") void WebBrowser.openBrowserAsync(to.url).catch(() => undefined);
    if (to.kind === "system") void Linking.openURL(to.url).catch(() => undefined);
    return false;
  }

  function onMessage(event: WebViewMessageEvent): void {
    if (!event.nativeEvent.url.startsWith(`${origin}/`)) return;
    const message = parsePageMessage(event.nativeEvent.data);
    switch (message?.type) {
      case "theme":
        return setPageColor(message.color);
      case "change-server":
        return onChangeServer();
      case "sign-in-failed":
        web.current?.reload();
        return Alert.alert("Couldn't sign in", message.message);
      case "file-failed":
        return Alert.alert("Couldn't download the file", "Please try again.");
      case "file":
        void shareFile(message.name, message.base64).catch((err: unknown) => Alert.alert("Couldn't save the file", messageOf(err)));
    }
  }

  // iOS hands the safe areas and the keyboard to the page, which is laid out for them. Android pads around it.
  const padding = android
    ? { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: keyboardVisible ? 0 : insets.bottom }
    : null;

  if (view.stopped) return <Unreachable reason="crashed" origin={origin} onRetry={() => reopen(pageUrl)} onChangeServer={onChangeServer} />;

  return (
    <KeyboardAvoidingView behavior="padding" enabled={android} style={[styles.fill, { backgroundColor: color }]}>
      <StatusBar style={isDarkColor(color) ? "light" : "dark"} />
      <View style={[styles.fill, padding]}>
        <WebView<object>
          key={view.key}
          ref={web}
          source={{ uri: view.url }}
          style={{ backgroundColor: color }}
          originWhitelist={["*"]}
          applicationNameForUserAgent="QotionApp/0.1"
          {...PAGE_SCRIPTS}
          sharedCookiesEnabled
          thirdPartyCookiesEnabled={false}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          allowsInlineMediaPlayback
          setSupportMultipleWindows
          webviewDebuggingEnabled={__DEV__}
          startInLoadingState
          renderLoading={() => (
            <View style={[styles.cover, { backgroundColor: color }]}>
              <ActivityIndicator color={palette.muted} />
            </View>
          )}
          renderError={() => (
            <Unreachable origin={origin} onRetry={() => web.current?.reload()} onChangeServer={onChangeServer} />
          )}
          onNavigationStateChange={(state) => {
            canGoBack.current = state.canGoBack;
            if (state.url.startsWith(`${origin}/`)) setPageUrl(state.url);
          }}
          onShouldStartLoadWithRequest={(request) => (request.isTopFrame ? route(request.url) : true)}
          onOpenWindow={({ nativeEvent }) => {
            // Links to this server (a file, a page in a new tab) stay in the app's single window.
            if (route(nativeEvent.targetUrl)) {
              web.current?.injectJavaScript(`location.assign(${JSON.stringify(nativeEvent.targetUrl)}); true;`);
            }
          }}
          onFileDownload={({ nativeEvent }) => web.current?.injectJavaScript(downloadScript(nativeEvent.downloadUrl))}
          onContentProcessDidTerminate={() => onCrash(pageUrl)}
          onRenderProcessGone={() => onCrash(pageUrl)}
          onMessage={onMessage}
        />
        {isSignInPage(pageUrl, origin) ? (
          <Pressable
            accessibilityRole="button"
            onPress={onChangeServer}
            style={[styles.server, { backgroundColor: color, paddingBottom: 12 + (android ? 0 : insets.bottom) }]}
          >
            <Text numberOfLines={1} style={[styles.serverText, { color: isDarkColor(color) ? "#a3a39f" : "#6b6b68" }]}>
              {origin.replace("https://", "")} · Change server
            </Text>
          </Pressable>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cover: { ...StyleSheet.absoluteFill, justifyContent: "center" },
  server: { paddingTop: 12, paddingHorizontal: 24, alignItems: "center" },
  serverText: { fontSize: 14 },
});
