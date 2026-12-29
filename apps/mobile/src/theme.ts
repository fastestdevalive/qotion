import { useColorScheme } from "react-native";

export interface Palette {
  background: string;
  card: string;
  text: string;
  muted: string;
  border: string;
  error: string;
}

const LIGHT: Palette = { background: "#ffffff", card: "#f7f7f5", text: "#191919", muted: "#6b6b68", border: "#d9d9d6", error: "#b3261e" };
const DARK: Palette = { background: "#191919", card: "#252525", text: "#ededec", muted: "#a3a39f", border: "#454545", error: "#ff9d94" };

export function usePalette(): Palette {
  return useColorScheme() === "dark" ? DARK : LIGHT;
}
