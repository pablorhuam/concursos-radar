import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS } from "../../src/core/filters.js";
import {
  DIGEST_CAP,
  digestKey,
  filtersInputSchema,
  isDue,
  maskContact,
  normalizeEmail,
  normalizePhone,
  manageUpdateSchema,
  selectForDigest,
  subscribeRequestSchema,
  windowId,
} from "../../src/core/subscription.js";
import { makeEdital } from "./helpers.js";

const body = (over: Record<string, unknown> = {}) => ({ channel: "email", contact: "a.teste@exemplo.invalid", frequency: "diaria", consent: true, consentTextVersion: "2026-01", ...over });

describe("email validation", () => {
  it("lowercases and trims a valid address", () => {
    expect(normalizeEmail("  Fulano.Teste@Exemplo.INVALID ")).toBe("fulano.teste@exemplo.invalid");
  });
  it.each([
    ["CRLF header injection", "a@exemplo.invalid\r\nBcc: x@exemplo.invalid"],
    ["LF only", "a@exemplo.invalid\nBcc: x@exemplo.invalid"],
    ["space inside", "a b@exemplo.invalid"],
    ["two at signs", "a@b@exemplo.invalid"],
    ["no domain dot", "a@localhost"],
    ["unicode local part", "jos\u00e9@exemplo.invalid"],
    ["unicode domain", "a@exemplo.\u00e7om"],
    ["leading dot", ".a@exemplo.invalid"],
    ["double dot", "a..b@exemplo.invalid"],
    ["numeric tld", "a@exemplo.123"],
    ["empty label", "a@exemplo..invalid"],
    ["too long (255)", `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.invalid`],
    ["local part over 64", `${"a".repeat(65)}@exemplo.invalid`],
    ["null byte", "a\u0000@exemplo.invalid"],
    ["empty", ""],
  ])("rejects %s", (_n, v) => {
    expect(normalizeEmail(v)).toBeNull();
  });
  it("accepts plus tags and 254 chars at most", () => {
    expect(normalizeEmail("a+tag@exemplo.invalid")).toBe("a+tag@exemplo.invalid");
    const long = `${"a".repeat(60)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.invalid`;
    expect(long.length).toBeLessThanOrEqual(254);
    expect(normalizeEmail(long)).toBe(long);
  });
});

describe("phone validation (E.164)", () => {
  it.each([
    ["+5511900000001", "+5511900000001"],
    ["+55 (11) 90000-0001", "+5511900000001"],
    ["11900000001", "+5511900000001"],
    ["1133330000", `+55${"1133330000"}`],
    ["+12025550123", "+12025550123"],
  ])("accepts %s", (raw, out) => expect(normalizePhone(raw)).toBe(out));
  it.each(["", "+0123456789", "+55", "+1234567", "+1234567890123456", "abc", "+55 11 9000a0001", "5511900000001", "+55\n11900000001", "00 55 11 90000 0001"])(
    "rejects %j",
    (raw) => expect(normalizePhone(raw)).toBeNull(),
  );
});

describe("request schemas", () => {
  it("accepts a minimal signup and fills empty filters", () => {
    const p = subscribeRequestSchema.parse(body());
    expect(p.filters).toEqual(EMPTY_FILTERS);
    expect(p.contact).toBe("a.teste@exemplo.invalid");
  });
  it("requires explicit consent: missing, false and truthy strings are rejected", () => {
    expect(subscribeRequestSchema.safeParse(body({ consent: undefined })).success).toBe(false);
    expect(subscribeRequestSchema.safeParse(body({ consent: false })).success).toBe(false);
    expect(subscribeRequestSchema.safeParse(body({ consent: "true" })).success).toBe(false);
  });
  it("rejects unknown fields, bad frequency, bad channel, a phone for the email channel", () => {
    expect(subscribeRequestSchema.safeParse(body({ extra: 1 })).success).toBe(false);
    expect(subscribeRequestSchema.safeParse(body({ frequency: "hora-em-hora" })).success).toBe(false);
    expect(subscribeRequestSchema.safeParse(body({ channel: "sms" })).success).toBe(false);
    expect(subscribeRequestSchema.safeParse(body({ contact: "+5511900000001" })).success).toBe(false);
    expect(subscribeRequestSchema.safeParse(body({ channel: "whatsapp", contact: "a.teste@exemplo.invalid" })).success).toBe(false);
  });
  it("filters use the site's ids, cap sizes, strip control characters and reject unknown keys", () => {
    const f = filtersInputSchema.parse({ carreiras: ["saude", "saude"], niveis: ["medio"], uf: "RJ", esfera: "federal", cargo: "  analista\n\tde   sistemas ", cidade: "Niterói" });
    expect(f).toEqual({ ...EMPTY_FILTERS, carreiras: ["saude"], niveis: ["medio"], uf: "RJ", esfera: "federal", cargo: "analista de sistemas", cidade: "Niterói" });
    expect(filtersInputSchema.safeParse({ carreiras: ["inexistente"] }).success).toBe(false);
    expect(filtersInputSchema.safeParse({ uf: "XX" }).success).toBe(false);
    expect(filtersInputSchema.safeParse({ cargo: "x".repeat(201) }).success).toBe(false);
    expect(filtersInputSchema.safeParse({ outra: 1 }).success).toBe(false);
  });
  it("manage update rejects unknown keys and a short token", () => {
    expect(manageUpdateSchema.safeParse({ token: "x".repeat(30), frequency: "semanal" }).success).toBe(true);
    expect(manageUpdateSchema.safeParse({ token: "x".repeat(30), role: "admin" }).success).toBe(false);
    expect(manageUpdateSchema.safeParse({ token: "curto" }).success).toBe(false);
  });
});

describe("windows and due computation (UTC, no DST)", () => {
  const t = (iso: string) => Date.parse(iso);
  it("cada-atualizacao: a new window every 6 hours from 00:00 UTC", () => {
    expect(windowId("cada-atualizacao", t("2026-01-05T00:30:00Z"))).toBe(windowId("cada-atualizacao", t("2026-01-05T05:59:59Z")));
    expect(windowId("cada-atualizacao", t("2026-01-05T06:00:00Z"))).not.toBe(windowId("cada-atualizacao", t("2026-01-05T05:59:59Z")));
  });
  it("diaria: the window turns over at 11:00 UTC (08:00 Brasilia)", () => {
    const before = windowId("diaria", t("2026-01-05T10:59:59Z"));
    const after = windowId("diaria", t("2026-01-05T11:00:00Z"));
    expect(after).not.toBe(before);
    expect(windowId("diaria", t("2026-01-06T10:59:59Z"))).toBe(after);
    expect(windowId("diaria", t("2026-01-06T11:00:00Z"))).not.toBe(after);
  });
  it("semanal: the window turns over on Monday 11:00 UTC", () => {
    // 2026-01-05 is a Monday.
    const sun = windowId("semanal", t("2026-01-04T23:00:00Z"));
    const monEarly = windowId("semanal", t("2026-01-05T10:59:59Z"));
    const monOn = windowId("semanal", t("2026-01-05T11:00:00Z"));
    expect(monEarly).toBe(sun);
    expect(monOn).not.toBe(monEarly);
    expect(windowId("semanal", t("2026-01-11T23:59:59Z"))).toBe(monOn);
    expect(windowId("semanal", t("2026-01-12T11:00:00Z"))).not.toBe(monOn);
  });
  it("isDue: due until the window is handled; the key is stable inside a window and differs across windows", () => {
    const now = t("2026-01-05T12:30:00Z");
    expect(isDue("diaria", undefined, now)).toBe(true);
    expect(isDue("diaria", windowId("diaria", now), now)).toBe(false);
    expect(isDue("diaria", windowId("diaria", now), now + 24 * 3_600_000)).toBe(true);
    expect(digestKey("s1", "diaria", now)).toBe(digestKey("s1", "diaria", now + 3_600_000));
    expect(digestKey("s1", "diaria", now)).not.toBe(digestKey("s2", "diaria", now));
    expect(digestKey("s1", "diaria", now)).not.toBe(digestKey("s1", "diaria", now + 24 * 3_600_000));
  });
});

describe("selectForDigest", () => {
  const since = "2026-01-05T00:00:00Z";
  const e = (id: string, iso: string, over = {}) => makeEdital({ id, coletadoEm: iso, ...over });
  const lookbackEdge = "2026-01-04T12:00:00Z";

  it("takes only editais collected after the baseline (minus the 12h look-back), newest first", () => {
    const list = [e("old", "2026-01-04T11:59:00Z"), e("edge", "2026-01-04T12:00:01Z"), e("new", "2026-01-05T08:00:00Z")];
    const r = selectForDigest(list, EMPTY_FILTERS, since);
    expect(r.items.map((x) => x.id)).toEqual(["new", "edge"]);
    expect(lookbackEdge < since).toBe(true);
  });
  it("applies the same filter semantics as the site: AND across types, OR inside carreira", () => {
    const list = [
      e("adm-sp", "2026-01-05T08:00:00Z", { uf: "SP" }),
      e("adm-rj", "2026-01-05T08:00:00Z", { uf: "RJ" }),
      e("saude-sp", "2026-01-05T08:00:00Z", { uf: "SP", carreiras: ["saude"], cargos: [{ nome: "Enfermeiro", carreiraId: "saude", escolaridade: "Superior" }] }),
    ];
    expect(selectForDigest(list, { ...EMPTY_FILTERS, uf: "SP", carreiras: ["administrativa"] }, since).items.map((x) => x.id)).toEqual(["adm-sp"]);
    expect(selectForDigest(list, { ...EMPTY_FILTERS, uf: "SP", carreiras: ["administrativa", "saude"] }, since).items.map((x) => x.id).sort()).toEqual(["adm-sp", "saude-sp"]);
    expect(selectForDigest(list, { ...EMPTY_FILTERS, cargo: "enfermeiro" }, since).items.map((x) => x.id)).toEqual(["saude-sp"]);
    expect(selectForDigest(list, { ...EMPTY_FILTERS, niveis: ["superior"] }, since).items.map((x) => x.id)).toEqual(["saude-sp"]);
  });
  it("skips closed editais and ids already handled", () => {
    const list = [e("closed", "2026-01-05T08:00:00Z", { status: "encerrado" }), e("seen", "2026-01-05T08:00:00Z"), e("fresh", "2026-01-05T09:00:00Z")];
    expect(selectForDigest(list, EMPTY_FILTERS, since, ["seen"]).items.map((x) => x.id)).toEqual(["fresh"]);
  });
  it(`caps at ${DIGEST_CAP} items but reports the total and every matched id`, () => {
    const list = Array.from({ length: 27 }, (_v, i) => e(`e${String(i).padStart(2, "0")}`, `2026-01-05T${String(i % 20).padStart(2, "0")}:00:00Z`));
    const r = selectForDigest(list, EMPTY_FILTERS, since);
    expect(r.items).toHaveLength(DIGEST_CAP);
    expect(r.total).toBe(27);
    expect(r.matchedIds).toHaveLength(27);
  });
});

describe("maskContact", () => {
  it("masks e-mail and phone so neither can be reconstructed", () => {
    expect(maskContact("fulano.teste@exemplo.invalid")).toBe("f***@e***.invalid");
    expect(maskContact("+5511900000001")).toBe("+55*******0001");
    expect(maskContact("+5511900000001")).not.toContain("90000");
    expect(maskContact("12345")).toBe("***");
  });
});

describe("browser safety of the shared contract", () => {
  it("src/core/subscription*.ts bundle for the browser with no Node built-in (so web/ can import the same schemas)", async () => {
    const { build } = await import("esbuild");
    const r = await build({
      stdin: { contents: 'export * from "./src/core/subscription.js"; export * from "./src/core/subscription-api.js";', resolveDir: process.cwd(), loader: "ts" },
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      logLevel: "silent",
    });
    expect(r.errors).toEqual([]);
    expect(r.outputFiles[0]?.text).not.toMatch(/node:|require\("(crypto|fs|buffer)"\)/);
  });
});
