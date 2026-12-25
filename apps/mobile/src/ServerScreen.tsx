import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { parseAddress } from "./address.ts";
import { Button } from "./Button.tsx";
import { fetchServerInfo } from "./server.ts";
import { usePalette } from "./theme.ts";

interface ServerScreenProps {
  initial: string;
  onConnect: (origin: string) => void;
  /** Set when the user came here from a server that still works. */
  onCancel?: () => void;
}

/** First screen: every Qotion is self-hosted, so the app asks where yours is. */
export function ServerScreen({ initial, onConnect, onCancel }: ServerScreenProps) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const [address, setAddress] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function connect(): Promise<void> {
    const parsed = parseAddress(address, __DEV__);
    if (!parsed.ok) return setError(parsed.message);
    setError(null);
    setBusy(true);
    try {
      await fetchServerInfo(parsed.origin);
      onConnect(parsed.origin);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect. Please try again.");
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: palette.background }]}>
      <StatusBar style="auto" />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}
      >
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>
          Connect to Qotion
        </Text>
        <Text style={[styles.body, { color: palette.muted }]}>Enter the address you use to open Qotion in a browser.</Text>
        <TextInput
          accessibilityLabel="Server address"
          autoCapitalize="none"
          autoComplete="url"
          autoCorrect={false}
          inputMode="url"
          onChangeText={(text) => {
            setAddress(text);
            setError(null);
          }}
          onSubmitEditing={() => void connect()}
          placeholder="https://notes.example.com"
          placeholderTextColor={palette.muted}
          returnKeyType="go"
          style={[styles.input, { color: palette.text, backgroundColor: palette.card, borderColor: error === null ? palette.border : palette.error }]}
          value={address}
        />
        {error === null ? null : (
          <Text accessibilityRole="alert" style={[styles.error, { color: palette.error }]}>
            {error}
          </Text>
        )}
        <Button label="Connect" busy={busy} onPress={() => void connect()} />
        {onCancel === undefined ? null : <Button label="Cancel" quiet onPress={onCancel} />}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, justifyContent: "center", gap: 14, paddingHorizontal: 24, width: "100%", maxWidth: 480, alignSelf: "center" },
  title: { fontSize: 28, fontWeight: "700", letterSpacing: -0.4 },
  body: { fontSize: 16, lineHeight: 23 },
  input: { minHeight: 50, borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, fontSize: 17 },
  error: { fontSize: 15, lineHeight: 21 },
});
