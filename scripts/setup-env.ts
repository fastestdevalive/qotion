// Creates or completes .env for a local run: generates the app's own secrets and copies the Google OAuth client
// from the downloaded client_secret*.json, if there is one. Never prints a value. Run with: pnpm setup:env [path/to/client.json]
// The release image carries this script too: `--dir <folder>` writes .env there and looks for the JSON there.
import { createECDH, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values, positionals } = parseArgs({ options: { dir: { type: "string" } }, allowPositionals: true });
const dir = values.dir === undefined ? root : resolve(values.dir);
const envPath = join(dir, ".env");

function findClientFile(): string | null {
  const [given] = positionals;
  if (given !== undefined) return resolve(given);
  const found = readdirSync(dir).filter((f) => f.startsWith("client_secret") && f.endsWith(".json"));
  if (found.length > 1) throw new Error("More than one client_secret*.json here: pass the one to use as an argument.");
  const [name] = found;
  return name === undefined ? null : join(dir, name);
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

function readClient(path: string): { id: string; secret: string } {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const id = field(field(parsed, "web"), "client_id");
  const secret = field(field(parsed, "web"), "client_secret");
  if (typeof id !== "string" || typeof secret !== "string" || !id || !secret) throw new Error("Not a Web application OAuth client file (needs web.client_id and web.client_secret).");
  return { id, secret };
}

let text = readFileSync(existsSync(envPath) ? envPath : join(root, ".env.example"), "utf8");
const line = (key: string): RegExp => new RegExp(`^${key}=(.*)$`, "m");
const current = (key: string): string => line(key).exec(text)?.[1]?.trim() ?? "";
function set(key: string, value: string): void {
  if (line(key).test(text)) text = text.replace(line(key), () => `${key}=${value}`);
  else text = `${text.trimEnd()}\n${key}=${value}\n`;
}

// Compose interpolates every service, so the MinIO pair must exist even when the s3 profile is off.
for (const key of ["BETTER_AUTH_SECRET", "INVITE_SECRET", "POSTGRES_PASSWORD", "MINIO_ROOT_USER", "MINIO_ROOT_PASSWORD"]) {
  if (current(key) === "") set(key, randomBytes(32).toString("hex"));
}
if (current("VAPID_PUBLIC_KEY") === "" && current("VAPID_PRIVATE_KEY") === "") {
  const pair = createECDH("prime256v1");
  set("VAPID_PUBLIC_KEY", pair.generateKeys("base64url"));
  set("VAPID_PRIVATE_KEY", pair.getPrivateKey("base64url"));
}

const clientFile = findClientFile();
if (clientFile !== null) {
  const client = readClient(clientFile);
  set("GOOGLE_CLIENT_ID", client.id);
  set("GOOGLE_CLIENT_SECRET", client.secret);
}

writeFileSync(envPath, text, { mode: 0o600 });
chmodSync(envPath, 0o600);
const google = current("GOOGLE_CLIENT_ID") === "" ? "off, passkeys only (no client_secret*.json found)" : "on";
console.log(`.env is ready. Google sign-in: ${google}.`);
