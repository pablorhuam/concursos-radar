import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const b64url = (buf: Buffer): string => buf.toString("base64url");

/** 256 bits of randomness, base64url. */
export function randomToken(): string {
  return b64url(randomBytes(32));
}

/** Short random id (128 bits). Not guessable and carries no contact data. */
export function randomId(): string {
  return b64url(randomBytes(16));
}

/** Confirmation tokens are stored only as this SHA-256 hash. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Keyed hash: dedupe pointers, suppression entries and rate-limit keys. The contact cannot be recovered or guessed offline without the pepper. */
export function hmacHex(pepper: string, purpose: string, value: string): string {
  return createHmac("sha256", pepper).update(`${purpose}\0${value}`).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Manage/unsubscribe token: `<subscriberId>.<mac>`. Nothing is stored for it: the mac is HMAC(pepper, id, version),
 * so it is never at rest in clear or hashed, cannot be forged without the pepper, and bumping the subscriber's
 * tokenVersion revokes every link already sent. It has no expiry by design (an unsubscribe link in an old
 * message must keep working).
 */
export function manageToken(pepper: string, subscriberId: string, tokenVersion: number): string {
  const mac = createHmac("sha256", pepper).update(`manage\0${subscriberId}\0${tokenVersion}`).digest();
  return `${subscriberId}.${b64url(mac)}`;
}

/** Id part of a manage token, or null when the shape is wrong. Does NOT prove the token is valid. */
export function manageTokenId(token: string): string | null {
  const m = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token);
  return m ? (m[1] as string) : null;
}

export function verifyManageToken(pepper: string, token: string, subscriberId: string, tokenVersion: number): boolean {
  return safeEqual(manageToken(pepper, subscriberId, tokenVersion), token);
}
