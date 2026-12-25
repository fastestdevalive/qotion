import { useEffect, useState } from "react";
import { Keyboard } from "react-native";

export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const subs = [
      Keyboard.addListener("keyboardDidShow", () => setVisible(true)),
      Keyboard.addListener("keyboardDidHide", () => setVisible(false)),
    ];
    return () => subs.forEach((sub) => sub.remove());
  }, []);
  return visible;
}
