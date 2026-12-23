import { createHash, createHmac, randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
/* Password hashing: scrypt (memory-hard, built into Node; no native dependency).
 * Phase 2 raised the cost from N=2^14 to N=2^16 (64 MiB per hash) and stores the parameters
 * in the hash: "scrypt$N,r,p$salt$key". Phase 1 hashes ("scrypt$salt$key", N=2^14) still
 * verify and are re-hashed with the current parameters at the next successful sign-in. */
const CURRENT = { N: 65536, r: 8, p: 1 };
const LEGACY = { N: 16384, r: 8, p: 1 };
const maxmem = (o: { N: number; r: number }) => 128 * o.N * o.r * 2;   // Node needs headroom above 128*N*r

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** Human-friendly pairing code: 8 chars from an alphabet without 0/O/1/I. */
export function pairingCode(): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const b = randomBytes(8);
  return Array.from(b, (x) => alphabet[x % alphabet.length]).join("");
}
export const normalisePairingCode = (c: string) => c.toUpperCase().replace(/[^0-9A-Z]/g, "");

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64, { ...CURRENT, maxmem: maxmem(CURRENT) });
  return `scrypt$${CURRENT.N},${CURRENT.r},${CURRENT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

function parse(stored: string) {
  const parts = stored.split("$");
  if (parts[0] !== "scrypt") return null;
  if (parts.length === 3) return { params: LEGACY, salt: parts[1]!, key: parts[2]! };
  if (parts.length !== 4) return null;
  const [N, r, p] = parts[1]!.split(",").map(Number);
  // bounded so a tampered hash cannot demand huge memory or CPU
  if (!N || !r || !p || N > 2 ** 17 || N < 2 ** 14 || r > 16 || p > 4) return null;
  return { params: { N, r, p }, salt: parts[2]!, key: parts[3]! };
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const h = parse(stored);
  if (!h || !h.salt || !h.key) return false;
  const expected = Buffer.from(h.key, "base64");
  const key = await scrypt(pw, Buffer.from(h.salt, "base64"), expected.length, { ...h.params, maxmem: maxmem(h.params) });
  return timingSafeEqual(key, expected);
}

export function needsRehash(stored: string): boolean {
  const h = parse(stored);
  return !h || h.params.N < CURRENT.N || h.params.r !== CURRENT.r || h.params.p !== CURRENT.p;
}

/** Well-formed hash of a random value: lets unknown-email sign-ins cost the same work. */
export const DUMMY_HASH = `scrypt$${CURRENT.N},${CURRENT.r},${CURRENT.p}$${randomBytes(16).toString("base64")}$${randomBytes(64).toString("base64")}`;

export function hmac(secret: string, data: string) {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
