import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";
import { usePalette } from "./theme.ts";

interface ButtonProps {
  label: string;
  onPress: () => void;
  busy?: boolean;
  quiet?: boolean;
}

export function Button({ label, onPress, busy = false, quiet = false }: ButtonProps) {
  const palette = usePalette();
  const color = quiet ? palette.text : palette.background;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { borderColor: quiet ? palette.border : palette.text, backgroundColor: quiet ? "transparent" : palette.text },
        pressed && styles.pressed,
      ]}
    >
      {busy ? <ActivityIndicator color={color} /> : <Text style={[styles.label, { color }]}>{label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 48, borderRadius: 8, borderWidth: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  label: { fontSize: 16, fontWeight: "600" },
  pressed: { opacity: 0.7 },
});
