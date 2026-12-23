/* Phase 5.1 (local configuration check, no external service): with a freshly generated VAPID key pair,
 * the web-push library the server uses produces a correctly signed and correctly encrypted push request.
 * The "push service" here is a local HTTP server on 127.0.0.1. It checks the VAPID JWT signature against
 * the public key, the audience and subject claims, and decrypts the aes128gcm body (RFC 8291) with the
 * browser-side keys. This proves the local VAPID configuration path; it does not prove delivery by a
 * real push service (FCM, Mozilla, Apple) or display on a phone. */
import { describe, it, expect, afterAll } from "vitest";
import http from "node:http";
import { AddressInfo } from "node:net";
import crypto from "node:crypto";
import * as webpush from "web-push";

const b64u = (b: Buffer) => b.toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");

function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, len: number) {
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, len));
}

/** RFC 8188 / RFC 8291 aes128gcm decryption as a browser would do it. */
function decrypt(body: Buffer, ua: crypto.ECDH, authSecret: Buffer) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  expect(rs).toBeGreaterThanOrEqual(18);
  const shared = ua.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]);
  const ikm = hkdf(authSecret, shared, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([d.update(ciphertext.subarray(0, ciphertext.length - 16)), d.final()]);
  // single record: the padding delimiter 0x02 follows the content
  const end = plain.lastIndexOf(2);
  return plain.subarray(0, end).toString("utf8");
}

let server: http.Server | undefined;
afterAll(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

describe("Web Push with a locally generated VAPID key pair (no external push service)", () => {
  it("signs the request with the VAPID key and encrypts the payload so only the subscribed browser can read it", async () => {
    const vapid = webpush.generateVAPIDKeys();
    const subject = "mailto:owner@example.invalid";
    // the browser side: P-256 key pair and 16-byte auth secret, as PushManager.subscribe() returns them
    const ua = crypto.createECDH("prime256v1");
    ua.generateKeys();
    const authSecret = crypto.randomBytes(16);

    const received: { headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => { received.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201).end(); });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const payload = JSON.stringify({ title: "Gas warning", body: "Open the app", tag: "alert-1" });
    // the request exactly as web-push.sendNotification() would send it (that call only speaks HTTPS);
    // this test posts it over plain HTTP to the local stand-in push service
    const reqd = webpush.generateRequestDetails(
      { endpoint: `${origin}/push/abc`, keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(authSecret) } },
      payload,
      { TTL: 60, urgency: "high", vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey } },
    );
    const res = await fetch(reqd.endpoint, { method: reqd.method, headers: reqd.headers as Record<string, string>, body: new Uint8Array(reqd.body as Buffer) });
    const result = { statusCode: res.status };
    expect(result.statusCode).toBe(201);
    expect(received).toHaveLength(1);
    const { headers, body } = received[0]!;
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(headers.ttl).toBe("60");
    expect(headers.urgency).toBe("high");

    // VAPID: "vapid t=<JWT>, k=<public key>", ES256 over the JWT, verified with the public key only
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(String(headers.authorization));
    expect(m, "VAPID authorization header").toBeTruthy();
    expect(m![2]).toBe(vapid.publicKey);
    const [h, p, sig] = m![1]!.split(".");
    const pubRaw = unb64u(vapid.publicKey);
    const jwk = { kty: "EC", crv: "P-256", x: b64u(pubRaw.subarray(1, 33)), y: b64u(pubRaw.subarray(33, 65)) };
    const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const ok = crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, unb64u(sig!));
    expect(ok).toBe(true);
    const claims = JSON.parse(unb64u(p!).toString("utf8")) as { aud: string; sub: string; exp: number };
    expect(claims.aud).toBe(origin);
    expect(claims.sub).toBe(subject);
    expect(claims.exp * 1000).toBeGreaterThan(Date.now());
    // a different key pair does not verify the same signature
    const other = unb64u(webpush.generateVAPIDKeys().publicKey);
    const otherKey = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(other.subarray(1, 33)), y: b64u(other.subarray(33, 65)) }, format: "jwk" });
    expect(crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key: otherKey, dsaEncoding: "ieee-p1363" }, unb64u(sig!))).toBe(false);

    // the payload is not readable in transit, and decrypts only with the browser's keys
    expect(body.includes(Buffer.from("Gas warning"))).toBe(false);
    expect(decrypt(body, ua, authSecret)).toBe(payload);
    const wrong = crypto.createECDH("prime256v1");
    wrong.generateKeys();
    expect(() => decrypt(body, wrong, authSecret)).toThrow();
  });
});
