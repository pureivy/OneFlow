import { describe, expect, it } from "vitest";
import { sanitizeForAudit } from "@/lib/audit";

describe("sanitizeForAudit", () => {
  it("비밀번호·PIN·토큰 해시를 지운다(중첩·배열 포함)", () => {
    const result = sanitizeForAudit({
      id: 1,
      loginId: "S0001",
      passwordHash: "scrypt$...",
      password_hash: "scrypt$...",
      employee: { name: "[샘플] 작업자", pinHash: "scrypt$...", pin_hash: "x" },
      sessions: [{ id: 3, tokenHash: "abc" }],
    });
    expect(result).toEqual({
      id: 1,
      loginId: "S0001",
      employee: { name: "[샘플] 작업자" },
      sessions: [{ id: 3 }],
    });
    expect(JSON.stringify(result)).not.toMatch(/scrypt|hash/i);
  });

  it("Date 는 ISO 문자열로, undefined 는 null 로", () => {
    expect(sanitizeForAudit({ at: new Date("2026-12-01T00:00:00Z"), note: undefined })).toEqual({
      at: "2026-12-01T00:00:00.000Z",
      note: null,
    });
    expect(sanitizeForAudit(undefined)).toBeNull();
  });
});
