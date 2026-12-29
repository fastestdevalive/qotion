import crypto from "node:crypto";
import type { PasskeyAssertion, PasskeyAttestation } from "@tn/core/contracts";

const FLAGS = { userPresent: 0x01, userVerified: 0x04, attested: 0x40 };

export interface CeremonyOverrides {
  origin?: string;
  rpId?: string;
  userVerified?: boolean;
}

export interface TestPasskey {
  id: string;
  create(challenge: string, overrides?: CeremonyOverrides): PasskeyAttestation;
  get(challenge: string, overrides?: CeremonyOverrides): PasskeyAssertion;
}

/** A software authenticator holding one ES256 passkey, so tests can sign real WebAuthn answers */
export function createTestPasskey(site: { origin: string; rpId: string }, credentialId: Buffer = crypto.randomBytes(32)): TestPasskey {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = credentialId.toString("base64url");
  const base = { id, rawId: id, type: "public-key" as const };

  const authData = (o: CeremonyOverrides, attested: Buffer | null): Buffer => {
    const flags = FLAGS.userPresent | (o.userVerified === false ? 0 : FLAGS.userVerified) | (attested === null ? 0 : FLAGS.attested);
    return Buffer.concat([sha256(o.rpId ?? site.rpId), Buffer.from([flags]), Buffer.alloc(4), attested ?? Buffer.alloc(0)]);
  };
  const clientData = (type: string, challenge: string, o: CeremonyOverrides): Buffer =>
    Buffer.from(JSON.stringify({ type, challenge, origin: o.origin ?? site.origin, crossOrigin: false }));

  return {
    id,
    create(challenge, overrides = {}) {
      const jwk = publicKey.export({ format: "jwk" });
      const coseKey = cbor(
        new Map<number, unknown>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(jwk.x!, "base64url")],
          [-3, Buffer.from(jwk.y!, "base64url")],
        ]),
      );
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(credentialId.length);
      const attested = Buffer.concat([Buffer.alloc(16), idLength, credentialId, coseKey]);
      const attestation = new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData(overrides, attested)],
      ]);
      return {
        ...base,
        response: {
          clientDataJSON: clientData("webauthn.create", challenge, overrides).toString("base64url"),
          attestationObject: cbor(attestation).toString("base64url"),
          transports: ["internal"],
        },
      };
    },
    get(challenge, overrides = {}) {
      const client = clientData("webauthn.get", challenge, overrides);
      const data = authData(overrides, null);
      return {
        ...base,
        response: {
          clientDataJSON: client.toString("base64url"),
          authenticatorData: data.toString("base64url"),
          signature: crypto.sign("sha256", Buffer.concat([data, sha256(client)]), privateKey).toString("base64url"),
        },
      };
    },
  };
}

const sha256 = (input: string | Buffer): Buffer => crypto.createHash("sha256").update(input).digest();

function cbor(value: unknown): Buffer {
  if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([cborHead(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  if (value instanceof Map) {
    return Buffer.concat([cborHead(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  }
  throw new Error("cbor: unsupported value");
}

function cborHead(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  return Buffer.from([(major << 5) | 25, length >> 8, length & 255]);
}
