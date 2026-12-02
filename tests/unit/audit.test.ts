import { describe, expect, it } from "vitest";
import { AUDIT_ALLOWED, AUDIT_EXCLUDED, buildAuditRow, PAYROLL_AUDIT_KEYS, sanitizeForAudit } from "@/lib/audit";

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

describe("허용 키 목록(M14 급여 — 금액·항목·메모·사유는 감사 기록에 남지 않는다)", () => {
  it("급여 테이블 둘이 같은 허용 목록을 쓴다", () => {
    expect(Object.keys(AUDIT_ALLOWED).sort()).toEqual(["payroll_run", "payroll_slip"]);
    expect(AUDIT_ALLOWED.payroll_run).toBe(PAYROLL_AUDIT_KEYS);
    expect(AUDIT_ALLOWED.payroll_slip).toBe(PAYROLL_AUDIT_KEYS);
    // 정본의 9개 + raw 행의 snake_case 표기
    expect([...PAYROLL_AUDIT_KEYS].filter((k) => !k.includes("_"))).toEqual([
      "id",
      "runId",
      "employeeId",
      "payMonth",
      "revision",
      "status",
      "slipCount",
      "changedFields",
      "kind",
    ]);
    expect([...PAYROLL_AUDIT_KEYS].filter((k) => k.includes("_"))).toEqual(["run_id", "employee_id", "pay_month", "slip_count", "changed_fields"]);
  });

  it("payroll_slip: drizzle 행을 통째로 넘겨도 허용 키만 남고 reason 칸도 비운다", () => {
    const slip = {
      id: 12,
      runId: 3,
      employeeId: 7,
      revision: 2,
      grossAmount: "3210000.00",
      deductionAmount: "321000.00",
      netAmount: "2889000.00",
      items: [
        { kind: "pay", label: "기본급여항목", amount: "3210000.00", basis: "월 209시간 기준" },
        { kind: "deduction", label: "공제항목", amount: "321000.00" },
      ],
      attendance: { workDays: 20, regularMinutes: 9600 },
      note: "가불 정산 포함",
      createdBy: 1,
      updatedBy: 1,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-01T00:00:00Z"),
    };
    const row = buildAuditRow({
      actor: { id: 1 },
      action: "update",
      entityTable: "payroll_slip",
      entityId: 12,
      before: slip,
      after: { ...slip, grossAmount: "3300000.00", netAmount: "2979000.00", changedFields: ["grossAmount", "netAmount", "items"], kind: "edit" },
      reason: "세무사 정정본 반영 — 3,300,000원으로 수정",
    });
    expect(row.before).toEqual({ id: 12, runId: 3, employeeId: 7, revision: 2 });
    expect(row.after).toEqual({ id: 12, runId: 3, employeeId: 7, revision: 2, changedFields: ["grossAmount", "netAmount", "items"], kind: "edit" });
    expect(row.reason).toBeNull();
    expect(JSON.stringify(row)).not.toMatch(/3210000|321000|2889000|3300000|2979000|3,300,000|기본급여|공제항목|209|가불|세무사|workDays|9600/);
    expect(row).toMatchObject({ userId: 1, action: "update", entityTable: "payroll_slip", entityId: "12" });
  });

  it("payroll_run: 요약(상태·차수·줄 수)은 남고 메모·합계·중첩 객체는 남지 않는다. raw 행(snake_case)도 같다", () => {
    const row = buildAuditRow({
      actor: { id: 1 },
      action: "status",
      entityTable: "payroll_run",
      entityId: 3,
      before: { id: 3, pay_month: "2026-11-01", status: "draft", revision: 1, note: "11월분", pay_on: "2026-12-10", confirmed_by: null },
      after: {
        id: 3,
        payMonth: "2026-11-01",
        status: "confirmed",
        revision: 1,
        slipCount: 4,
        kind: "confirm",
        totalNet: "11556000.00",
        totals: { gross: "12840000.00" },
        slips: [{ employeeId: 7, netAmount: "2889000.00" }],
        note: "11월분",
      },
      reason: "확정",
    });
    expect(row.before).toEqual({ id: 3, pay_month: "2026-11-01", status: "draft", revision: 1 });
    expect(row.after).toEqual({ id: 3, payMonth: "2026-11-01", status: "confirmed", revision: 1, slipCount: 4, kind: "confirm" });
    expect(row.reason).toBeNull();
    expect(JSON.stringify(row)).not.toMatch(/11556000|12840000|2889000|11월분|2026-12-10|totals|slips/);
  });

  it("허용 키라도 값의 모양이 맞지 않으면 버린다(금액·문장을 허용 키에 실어 보내지 못한다)", () => {
    const cleaned = sanitizeForAudit(
      {
        id: "12", // 정수만
        runId: 3.5,
        employeeId: 7,
        revision: { n: 2, grossAmount: "1.00" }, // 중첩 객체
        slipCount: "2889000.00",
        status: "실지급 2,889,000원",
        kind: "gross=3210000.00 net=2889000.00",
        payMonth: "2026-11",
        changedFields: ["netAmount", "실지급 2889000", 2889000, { amount: "1.00" }, "x".repeat(41)],
      },
      "payroll_slip",
    );
    expect(cleaned).toEqual({ employeeId: 7, payMonth: "2026-11", changedFields: ["netAmount"] });
    // 숫자로만 된 글(금액 모양)은 코드가 아니다
    expect(sanitizeForAudit({ kind: "2889000", status: "2889000.00" }, "payroll_run")).toEqual({});
  });

  it("배열은 원소마다 걸러지고, 객체가 아닌 값은 통째로 버린다", () => {
    expect(
      sanitizeForAudit(
        [{ id: 1, employeeId: 7, netAmount: "2889000.00" }, "2889000.00", 2889000, null, [{ id: 9 }], { id: 2, items: [{ amount: "1.00" }] }],
        "payroll_slip",
      ),
    ).toEqual([{ id: 1, employeeId: 7 }, { id: 2 }]);
    expect(sanitizeForAudit("실지급 2,889,000원", "payroll_slip")).toBeNull();
    expect(sanitizeForAudit(2889000, "payroll_run")).toBeNull();
    expect(sanitizeForAudit(new Date("2026-12-01T00:00:00Z"), "payroll_run")).toBeNull();
    expect(sanitizeForAudit(undefined, "payroll_run")).toBeNull();
    const row = buildAuditRow({ actor: null, action: "export", entityTable: "payroll_run", entityId: 3, after: { kind: "ledger_csv", payMonth: "2026-11-01", slipCount: 4 } });
    expect(row).toMatchObject({ before: null, after: { kind: "ledger_csv", payMonth: "2026-11-01", slipCount: 4 }, reason: null });
  });

  it("다른 테이블은 허용 목록의 영향을 받지 않는다", () => {
    expect(sanitizeForAudit({ id: 1, netAmount: "1.00", note: "n" }, "payment")).toEqual({ id: 1, netAmount: "1.00", note: "n" });
    expect(buildAuditRow({ actor: null, action: "update", entityTable: "app_setting", entityId: "payroll_officer_user_ids", after: { value: [3] }, reason: "지정" })).toMatchObject({
      after: { value: [3] },
      reason: "지정",
    });
  });
});
