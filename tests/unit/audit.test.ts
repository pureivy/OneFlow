import { describe, expect, it } from "vitest";
import { AUDIT_EXCLUDED, buildAuditRow, sanitizeForAudit } from "@/lib/audit";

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

describe("테이블별 제외 키(M13 근태·휴가의 개인정보)", () => {
  it("제외 표는 휴가의 사유·반려 사유와 출퇴근 기록의 메모다", () => {
    expect(AUDIT_EXCLUDED).toEqual({
      leave_request: { keys: ["reason", "decideNote", "decide_note"], dropReason: true },
      attendance_record: { keys: ["note"] },
    });
  });

  it("leave_request: before/after 의 reason·decide_note 를 지우고(중첩·배열 포함) audit_log.reason 도 비운다", () => {
    const row = buildAuditRow({
      actor: { id: 7 },
      action: "status",
      entityTable: "leave_request",
      entityId: 3,
      before: { id: 3, status: "requested", leaveType: "annual", reason: "병원 진료", decideNote: null },
      after: {
        id: 3,
        status: "rejected",
        reason: "병원 진료",
        decideNote: "인원 부족",
        decide_note: "인원 부족",
        overlapping: [{ id: 2, reason: "가족 행사", days: "1.0" }],
      },
      reason: "인원 부족",
    });
    expect(row.before).toEqual({ id: 3, status: "requested", leaveType: "annual" });
    expect(row.after).toEqual({ id: 3, status: "rejected", overlapping: [{ id: 2, days: "1.0" }] });
    expect(row.reason).toBeNull();
    expect(JSON.stringify(row)).not.toMatch(/병원|인원 부족|가족/);
    expect(row).toMatchObject({ userId: 7, action: "status", entityTable: "leave_request", entityId: "3" });
  });

  it("attendance_record: note 는 지우되 정정 사유(audit_log.reason)는 남긴다", () => {
    const row = buildAuditRow({
      actor: { id: 7, actingEmployeeId: 4 },
      action: "update",
      entityTable: "attendance_record",
      entityId: 9,
      before: { id: 9, clockOutAt: null, note: "몸이 안 좋아 조퇴" },
      after: { id: 9, clockOutAt: new Date("2026-12-01T09:00:00Z"), note: "몸이 안 좋아 조퇴", breakMinutes: 60 },
      reason: "퇴근 누락 정정",
    });
    expect(row.before).toEqual({ id: 9, clockOutAt: null });
    expect(row.after).toEqual({ id: 9, clockOutAt: "2026-12-01T09:00:00.000Z", breakMinutes: 60 });
    expect(row.reason).toBe("퇴근 누락 정정");
    expect(row.actingEmployeeId).toBe(4);
  });

  it("다른 테이블의 reason·note 는 그대로 남는다(제외는 entityTable 이 맞을 때만)", () => {
    const row = buildAuditRow({
      actor: null,
      action: "delete",
      entityTable: "leave_grant",
      entityId: 1,
      before: { id: 1, note: "잘못 부여", reason: "x", decideNote: "y" },
      reason: "잘못 부여",
    });
    expect(row.before).toEqual({ id: 1, note: "잘못 부여", reason: "x", decideNote: "y" });
    expect(row.after).toBeNull();
    expect(row.reason).toBe("잘못 부여");
    // 테이블을 주지 않은 호출은 예전과 같다.
    expect(sanitizeForAudit({ reason: "r", note: "n" })).toEqual({ reason: "r", note: "n" });
    expect(sanitizeForAudit({ reason: "r", note: "n", status: "approved" }, "leave_request")).toEqual({ note: "n", status: "approved" });
  });
});
