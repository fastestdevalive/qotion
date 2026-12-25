import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { safeFileName } from "./page.ts";

/** Saves a downloaded file to the app's cache and opens the share sheet, where it can be saved or sent on. */
export async function shareFile(name: string, base64: string): Promise<void> {
  const file = new File(Paths.cache, safeFileName(name));
  if (file.exists) file.delete();
  file.create();
  file.write(base64, { encoding: "base64" });
  await Sharing.shareAsync(file.uri);
}
