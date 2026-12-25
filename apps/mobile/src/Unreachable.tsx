import { Platform, StyleSheet, Text, View } from "react-native";
import { Button } from "./Button.tsx";
import { usePalette } from "./theme.ts";

interface UnreachableProps {
  /** Why the page is not showing: the server did not answer, or the page keeps stopping. */
  reason?: "offline" | "crashed";
  origin: string;
  onRetry: () => void;
  onChangeServer: () => void;
}

/** Covers the web view when the server cannot be loaded. */
export function Unreachable({ reason = "offline", origin, onRetry, onChangeServer }: UnreachableProps) {
  const palette = usePalette();
  const crashed = reason === "crashed";
  return (
    <View style={[styles.cover, { backgroundColor: palette.background }]}>
      <Text style={[styles.title, { color: palette.text }]}>{crashed ? "The page stopped working" : "Can't reach your server"}</Text>
      <Text style={[styles.body, { color: palette.muted }]}>
        {crashed
          ? `It closed twice in a row.${Platform.OS === "android" ? " Updating Android System WebView in the Play Store can fix this." : ""}`
          : `Check this phone's connection, and that ${origin} is running.`}
      </Text>
      <Button label="Try again" onPress={onRetry} />
      <Button label="Change server" quiet onPress={onChangeServer} />
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, justifyContent: "center", gap: 14, padding: 24 },
  title: { fontSize: 22, fontWeight: "700", textAlign: "center" },
  body: { fontSize: 16, lineHeight: 23, textAlign: "center" },
});
