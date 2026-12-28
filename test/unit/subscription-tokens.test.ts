import { describe, expect, it } from "vitest";
import { hmacHex, manageToken, manageTokenId, randomId, randomToken, safeEqual, sha256Hex, verifyManageToken } from "../../src/subscriptions/tokens.js";

const PEPPER = "p".repeat(40);

describe("tokens", () => {
  it("random tokens are 256 bits, url-safe and never repeat", () => {
    const set = new Set(Array.from({ length: 200 }, randomToken));
    expect(set.size).toBe(200);
    for (const t of set) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
  it("the stored form of a confirmation token is its SHA-256, which is not the token", () => {
    const t = randomToken();
    expect(sha256Hex(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(t)).not.toContain(t);
    expect(sha256Hex(t)).toBe(sha256Hex(t));
  });
  it("manage token verifies only for its id, version and pepper", () => {
    const id = randomId();
    const tok = manageToken(PEPPER, id, 0);
    expect(manageTokenId(tok)).toBe(id);
    expect(verifyManageToken(PEPPER, tok, id, 0)).toBe(true);
    expect(verifyManageToken(PEPPER, tok, id, 1)).toBe(false); // revoked by bumping tokenVersion
    expect(verifyManageToken("q".repeat(40), tok, id, 0)).toBe(false);
    expect(verifyManageToken(PEPPER, tok, randomId(), 0)).toBe(false);
    expect(verifyManageToken(PEPPER, `${id}.${"A".repeat(43)}`, id, 0)).toBe(false);
  });
  it("rejects malformed manage tokens", () => {
    for (const bad of ["", "abc", "a.b", `${randomId()}.short`, `${randomId()}.${"A".repeat(43)}.x`, `../${randomId()}`]) expect(manageTokenId(bad)).toBeNull();
  });
  it("safeEqual compares equal-length strings and refuses different lengths without throwing", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
  it("keyed hashes differ by purpose and pepper and do not contain the value", () => {
    const a = hmacHex(PEPPER, "contact", "a@exemplo.invalid");
    expect(a).not.toContain("exemplo");
    expect(a).not.toBe(hmacHex(PEPPER, "ip", "a@exemplo.invalid"));
    expect(a).not.toBe(hmacHex("q".repeat(40), "contact", "a@exemplo.invalid"));
  });
});
