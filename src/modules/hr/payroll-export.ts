import { eq } from "drizzle-orm";
import { appUser } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { verifySecret } from "@/lib/auth-core";
import { toCsv, type CsvCell } from "@/lib/csv";
import type { Db } from "@/lib/db";
import { LOGIN_LOCK_MINUTES, MAX_LOGIN_FAILURES } from "@/modules/auth/service";
import { formatHourMinute } from "./calc";
import type { PayrollViewer } from "./payroll-access";
import { isPayMonth, PAYROLL_KIND_LABELS } from "./payroll-labels";
import { getPayrollAccess, getPayrollLedger, getSlipDocument, type Ledger, type SlipDocument } from "./payroll-queries";

/**
 * 급여 자료의 반출(M14): 급여대장 CSV 와 명세 PDF. Route Handler 의 본체이고 Next API 를 쓰지 않는다(통합 테스트가 직접 부른다).
 *
 * - 순서: 로그인(401) → 비밀번호 변경 대상·현장 단말(403) → 권한·본인·확정 상태가 아니면 **404**(403 이 아니다 —
 *   그 달·그 id 의 급여 자료가 있는지조차 알려 주지 않는다. 다른 핸들러의 "권한 없음 = 403" 관례와 다르다).
 * - 급여대장 CSV 는 **현재 비밀번호를 다시 받는다**(쿠키만으로는 반출되지 않게). 틀리면 로그인과 같은 칸
 *   (`failed_login_count`·`locked_until`)에 실패를 세어 5회에 5분 잠근다 — 훔친 세션으로 비밀번호를 맞혀 보는 길을 막는다.
 * - 반출할 때마다 감사 기록(action "export")을 남긴다. 금액·직원 이름은 남지 않는다(허용 키만: 달, 차수, 줄 수, kind).
 * - 파일 이름에 직원 이름을 넣지 않는다.
 */
export const LEDGER_CSV_HEADER = ["급여 월", "차수", "사번", "이름", "부서", "구분", "항목", "금액", "계산방법"] as const;
export const LEDGER_TOTAL_LABELS = { gross: "지급 합계", deduction: "공제 합계", net: "실지급" } as const;

/**
 * 급여대장 CSV: 직원 × 항목 한 줄씩(긴 표) + 직원마다 지급 합계·공제 합계·실지급 줄. 금액은 저장된 값 그대로(소수 둘째 자리)다.
 * 줄의 합이 화면의 합계와 같다(같은 `getPayrollLedger`).
 */
export function ledgerToCsv(ledger: Ledger): string {
  const rows: CsvCell[][] = [];
  for (const r of ledger.rows) {
    const head = [ledger.month, ledger.revision, r.employee.employeeNo, r.employee.name, r.employee.departmentName ?? ""];
    for (const item of r.slip.items) rows.push([...head, PAYROLL_KIND_LABELS[item.kind], item.label, item.amount, item.basis ?? ""]);
    rows.push([...head, "합계", LEDGER_TOTAL_LABELS.gross, r.slip.gross, ""]);
    rows.push([...head, "합계", LEDGER_TOTAL_LABELS.deduction, r.slip.deduction, ""]);
    rows.push([...head, "합계", LEDGER_TOTAL_LABELS.net, r.slip.net, r.attendance ? `근로일수 ${r.attendance.summary.workDays}일 · 실근로 ${formatHourMinute(r.attendance.summary.worked)}` : ""]);
  }
  return toCsv(LEDGER_CSV_HEADER, rows);
}

type ExportUser = PayrollViewer & { employeeId: number | null; actingEmployeeId?: number | null };

export type PasswordCheck = "ok" | "wrong" | "locked";

/** 현재 비밀번호 다시 확인(로그인과 같은 실패 횟수·잠금 칸을 쓴다). `at`은 실제 시각(systemNow) */
export async function recheckPassword(db: Db, userId: number, password: string, at: Date): Promise<PasswordCheck> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ passwordHash: appUser.passwordHash, failedLoginCount: appUser.failedLoginCount, lockedUntil: appUser.lockedUntil }).from(appUser).where(eq(appUser.id, userId)).for("update").limit(1);
    if (!row) return "wrong";
    if (row.lockedUntil && row.lockedUntil.getTime() > at.getTime()) return "locked";
    if (await verifySecret(password, row.passwordHash)) {
      if (row.failedLoginCount !== 0 || row.lockedUntil !== null) await tx.update(appUser).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(appUser.id, userId));
      return "ok";
    }
    const failures = row.failedLoginCount + 1;
    const lock = failures >= MAX_LOGIN_FAILURES;
    await tx.update(appUser).set({ failedLoginCount: lock ? 0 : failures, lockedUntil: lock ? new Date(at.getTime() + LOGIN_LOCK_MINUTES * 60_000) : null }).where(eq(appUser.id, userId));
    return lock ? "locked" : "wrong";
  });
}

export type LedgerExportResponse =
  | { status: 401 | 404 | 400 }
  | { status: 403; reason: "account" | "password" | "locked" }
  | { status: 200; csv: string; asciiName: string; fileName: string; rowCount: number };

/** 급여대장 CSV(POST 본문의 달과 현재 비밀번호). 401 → 403(계정) → 404(권한 없음) → 400(달·비밀번호 없음) → 403(비밀번호) → 404(확정본 없음) → 200 */
export async function runLedgerExport(db: Db, user: ExportUser | null, input: { month: string | null; password: string | null }, at: Date): Promise<LedgerExportResponse> {
  if (!user) return { status: 401 };
  if (user.role === "floor" || user.mustChangePassword) return { status: 403, reason: "account" };
  if (!(await getPayrollAccess(user, db)).canPayroll) return { status: 404 };
  if (!input.month || !isPayMonth(input.month) || !input.password) return { status: 400 };
  const check = await recheckPassword(db, user.id, input.password, at);
  if (check !== "ok") return { status: 403, reason: check === "locked" ? "locked" : "password" };
  const ledger = await getPayrollLedger(user, input.month, db);
  if (!ledger) return { status: 404 };
  const csv = ledgerToCsv(ledger);
  await db.transaction((tx) => writeAudit(tx, { actor: user, action: "export", entityTable: "payroll_run", after: { payMonth: `${ledger.month}-01`, revision: ledger.revision, slipCount: ledger.rows.length, kind: "ledger_csv" } }));
  const compact = ledger.month.replace("-", "");
  return { status: 200, csv, asciiName: `oneflow-payroll-${compact}.csv`, fileName: `급여대장 ${ledger.month}.csv`, rowCount: ledger.rows.length };
}

export type PayslipResponse = { status: 401 | 403 | 404 } | { status: 200; document: SlipDocument; asciiName: string; fileName: string };

/** 명세 PDF 의 권한 확인과 자료(렌더는 핸들러가 한다). 남의 명세를 열면 감사 기록을 남긴다. */
export async function runPayslipRequest(db: Db, user: ExportUser | null, slipId: number | null): Promise<PayslipResponse> {
  if (!user) return { status: 401 };
  if (user.role === "floor" || user.mustChangePassword) return { status: 403 };
  if (slipId === null) return { status: 404 };
  const document = await getSlipDocument(user, slipId, db);
  if (!document) return { status: 404 };
  if (!document.self) {
    await db.transaction((tx) => writeAudit(tx, { actor: user, action: "export", entityTable: "payroll_slip", entityId: document.id, after: { id: document.id, employeeId: document.employee.id, payMonth: `${document.month}-01`, revision: document.revision, kind: "payslip_pdf" } }));
  }
  const compact = document.month.replace("-", "");
  // 파일 이름에 직원 이름을 넣지 않는다(사번만)
  return { status: 200, document, asciiName: `payslip-${compact}-${document.employee.employeeNo.replace(/[^A-Za-z0-9]/g, "")}.pdf`, fileName: `급여명세서 ${document.month} ${document.employee.employeeNo}.pdf` };
}
