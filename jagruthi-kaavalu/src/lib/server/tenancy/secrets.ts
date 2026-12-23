/* Encrypted storage of household-database passwords (Phase 4.5).
 *
 * AES-256-GCM from Node's crypto (no custom cryptography). The master keys live OUTSIDE the database and
 * the repository, in TENANT_SECRET_KEYS ("v1:<base64 32 bytes>,v2:<...>"); TENANT_SECRET_ACTIVE_KEY
 * names the key used for new ciphertexts (default: the last one listed). Older keys stay listed until
 * every credential encrypted with them has been rotated (`npm run tenancy -- rekey`).
 *
 * Additional authenticated data binds each ciphertext to its registry row (household, purpose, version),
 * so a ciphertext copied onto another household's row fails to decrypt.
 *
 * Limitation (docs/security/TENANT_CREDENTIAL_MANAGEMENT.md): any process holding the master key and
 * read access to tenant_credentials can decrypt every household's runtime password. This is encryption
 * at rest for the registry, not isolation from a compromised application process. */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type Ciphertext = { keyId: string; iv: Buffer; ciphertext: Buffer; tag: Buffer };
type KeyRing = { keys: Map<string, Buffer>; active: string };

let cached: { raw: string; active: string; ring: KeyRing } | null = null;

export function keyRing(env: NodeJS.ProcessEnv = process.env): KeyRing {
  const raw = env.TENANT_SECRET_KEYS ?? "";
  const activeRaw = env.TENANT_SECRET_ACTIVE_KEY ?? "";
  if (cached && cached.raw === raw && cached.active === activeRaw) return cached.ring;
  if (!raw.trim()) throw new Error("TENANT_SECRET_KEYS is not configured (required in database tenancy mode)");
  const keys = new Map<string, Buffer>();
  let last = "";
  for (const part of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^([a-z0-9]{1,16}):([A-Za-z0-9+/=_-]{40,64})$/);
    if (!m) throw new Error("TENANT_SECRET_KEYS entries must look like v1:<base64 of 32 random bytes>");
    const key = Buffer.from(m[2]!, "base64");
    if (key.length !== 32) throw new Error(`TENANT_SECRET_KEYS key ${m[1]} must decode to exactly 32 bytes`);
    if (keys.has(m[1]!)) throw new Error(`TENANT_SECRET_KEYS lists key ${m[1]} twice`);
    keys.set(m[1]!, key);
    last = m[1]!;
  }
  const active = activeRaw || last;
  if (!keys.has(active)) throw new Error(`TENANT_SECRET_ACTIVE_KEY "${active}" is not in TENANT_SECRET_KEYS`);
  const ring = { keys, active };
  cached = { raw, active: activeRaw, ring };
  return ring;
}

export const aadFor = (householdId: string, purpose: string, version: number) => Buffer.from(`jk-tenant-cred:${householdId}:${purpose}:${version}`, "utf8");

export function encryptSecret(plaintext: string, aad: Buffer, env: NodeJS.ProcessEnv = process.env): Ciphertext {
  const ring = keyRing(env);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", ring.keys.get(ring.active)!, iv);
  c.setAAD(aad);
  const ciphertext = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return { keyId: ring.active, iv, ciphertext, tag: c.getAuthTag() };
}

export function decryptSecret(ct: Ciphertext, aad: Buffer, env: NodeJS.ProcessEnv = process.env): string {
  const key = keyRing(env).keys.get(ct.keyId);
  if (!key) throw new Error("TENANT_SECRET_KEY_UNAVAILABLE");
  const d = createDecipheriv("aes-256-gcm", key, ct.iv);
  d.setAAD(aad);
  d.setAuthTag(ct.tag);
  try {
    return Buffer.concat([d.update(ct.ciphertext), d.final()]).toString("utf8");
  } catch {
    throw new Error("TENANT_SECRET_INVALID");   // wrong key, tampered row or AAD mismatch: never the details
  }
}

/** A fresh base64 key for TENANT_SECRET_KEYS (printed only by the explicit `tenancy -- new-key` command). */
export const newMasterKey = () => randomBytes(32).toString("base64");
