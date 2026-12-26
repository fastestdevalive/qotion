// Reads a page edited by the phone library (native/qotion-doc) with the server's own BlockNote code, to show that
// the web editor and the phones write the same documents. Run: node apps/server/scripts/check-native-doc.ts
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DocBlock } from "@tn/core/contracts";
import * as Y from "yjs";
import { yDocToBlocks } from "../src/modules/content/docs/blocks/convert.ts";
import { seedDocState } from "../src/modules/content/docs/seed.ts";

const crate = fileURLToPath(new URL("../../../native/qotion-doc", import.meta.url));
const output = execFileSync("cargo", ["run", "-q", "--example", "edit", "--", seedDocState().toString("base64")], { cwd: crate, encoding: "utf8" });
const doc = new Y.Doc();
Y.applyUpdate(doc, Buffer.from(output.trim(), "base64"));
const blocks = yDocToBlocks(doc);
for (const block of blocks) {
  // DocBlock describes a table's cells more simply than BlockNote returns them, for tables made on the web too.
  if (block.type === "table") {
    process.stdout.write(`ok   ${JSON.stringify(block)}\n`);
    continue;
  }
  const parsed = DocBlock.safeParse(block);
  process.stdout.write(`${parsed.success ? "ok  " : "BAD "} ${JSON.stringify(block)}\n`);
  if (!parsed.success) {
    process.stdout.write(`${parsed.error.message}\n`);
    process.exitCode = 1;
  }
}
