import { describe, expect, it } from "vitest";
import { dayKey, isRecent } from "../../src/core/recency.js";

// 2025-07-10 15:00 in Brasilia (UTC-3)
const NOW = new Date("2025-07-10T18:00:00Z");

describe("isRecent", () => {
  it("day 29 is recent", () => expect(isRecent("2025-06-11", undefined, NOW)).toBe(true));
  it("day 30 is recent (inclusive)", () => expect(isRecent("2025-06-10", undefined, NOW)).toBe(true));
  it("day 31 is not recent", () => expect(isRecent("2025-06-09", undefined, NOW)).toBe(false));
  it("published today is recent", () => expect(isRecent("2025-07-10", undefined, NOW)).toBe(true));
  it("future publication date is not recent", () => expect(isRecent("2025-07-11", undefined, NOW)).toBe(false));

  it("excludes encerradas: inscricoesAte yesterday", () => {
    expect(isRecent("2025-07-01", "2025-07-09", NOW)).toBe(false);
  });
  it("inscricoesAte today is still open", () => expect(isRecent("2025-07-01", "2025-07-10", NOW)).toBe(true));
  it("inscricoesAte tomorrow is open", () => expect(isRecent("2025-07-01", "2025-07-11", NOW)).toBe(true));
  it("unknown inscricoesAte does not exclude", () => expect(isRecent("2025-07-01", undefined, NOW)).toBe(true));

  it("uses Brasilia day boundaries, not UTC", () => {
    // 2025-07-11T01:30Z is still 2025-07-10 22:30 in Brasilia
    const lateNight = new Date("2025-07-11T01:30:00Z");
    expect(isRecent("2025-07-10", undefined, lateNight)).toBe(true);
    expect(isRecent("2025-06-10", undefined, lateNight)).toBe(true); // day 30
    expect(isRecent("2025-06-09", undefined, lateNight)).toBe(false); // day 31
    // an ISO instant just after UTC midnight is still the previous Brasilia day
    expect(isRecent("2025-07-11T01:00:00Z", undefined, lateNight)).toBe(true);
  });

  it("inscricoesAte as datetime is compared by Brasilia day", () => {
    // 2025-07-11T02:00Z = 2025-07-10 23:00 Brasilia, still today
    expect(isRecent("2025-07-01", "2025-07-11T02:00:00Z", NOW)).toBe(true);
    // 2025-07-10T02:00Z = 2025-07-09 23:00 Brasilia, yesterday: closed
    expect(isRecent("2025-07-01", "2025-07-10T02:00:00Z", NOW)).toBe(false);
  });

  it("garbage dates are not recent and never throw", () => {
    expect(isRecent("not a date", undefined, NOW)).toBe(false);
    expect(isRecent("2025-07-01", "xx", NOW)).toBe(false);
  });
});

describe("dayKey", () => {
  it("converts instants to Brasilia day", () => {
    expect(dayKey("2025-01-01T02:59:00Z")).toBe("2024-12-31");
    expect(dayKey("2025-01-01T03:00:00Z")).toBe("2025-01-01");
  });
});
