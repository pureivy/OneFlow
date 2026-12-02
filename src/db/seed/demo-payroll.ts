import { eq, inArray } from "drizzle-orm";
import { appUser, employee, payrollRun } from "@/db/schema";
import type { Db } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { monthRange } from "@/modules/hr/calc";
import { getPayrollOfficerIds } from "@/modules/hr/payroll-officers";
import { confirmPayrollRun, createPayrollRun, savePayrollSlip, type PayrollActor } from "@/modules/hr/payroll-service";
import { saveEmployee } from "@/modules/org/service";
import type { SeedOptions } from "./base";

/**
 * 시연 시드 — 급여(M14). 기본 시드에는 급여 자료가 없다. 여기서만 **[샘플] 지난달 급여**를 넣고, 전부 hr 의 service 로 만든다.
 * 기준일 D = `startedOn`, 급여 월 = D 의 앞 달.
 *
 *   담당자   **아무도 지정하지 않는다.** [샘플] 계정은 모두 같은 시드 비밀번호를 쓰고 첫 로그인 변경도 강제하지 않으므로, 시드가 담당자를
 *            지정하면 그 DB 에 실제 급여가 들어갔을 때 시드 비밀번호를 아는 누구나 급여대장을 보게 된다(시스템 관리자 S4001 이면
 *            "관리자 ≠ 급여"도 무너진다). 담당자 지정은 시연에서 대표가 급여 › 담당자에서 직접 해 보인다
 *   급여 월  대표(S0001)가 지난달 급여 월을 만들고(지급일 = D 가 든 달의 10일) 네 사람의 명세를 입력한 뒤 확정
 *   명세     현장 작업자 1·2(S2011·S2012), 생산 담당(S2002), 관리 담당(S4002) — 근태 시연(M13)의 네 사람
 *            항목 이름·금액은 모두 **[샘플] 둥근 숫자**이고 실제 요율·세액으로 계산한 것이 아니다(이 프로그램은 급여를 계산하지 않는다)
 *   확정     근태 시연의 퇴근 누락이 지난달에 들 수 있어 "확인했음"으로 확정한다. 확정되면 지난달 근태가 잠긴다
 *            (시연에서 지난달 근태를 고쳐 보려면 대표로 마감 해제)
 *
 * 멱등·안전: **급여 월이 하나라도 있거나 급여 담당자가 이미 지정돼 있으면 아무것도 하지 않는다**(실제 급여가 든 DB 에 [샘플]을 얹지 않는다).
 * 대상 직원과 급여를 입력하는 대표는 **이름이 `[샘플]`로 시작할 때만** 쓴다(사번이 같은 실제 직원에게 [샘플] 급여를 붙이지 않고,
 * 실제 대표의 이름으로 [샘플] 급여를 확정하지 않는다).
 * 필요한 기본 시드 계정·직원이 없으면(자료를 바꾼 DB) 건너뛴다. 확정 조건(승인 대기 휴가 등)에 걸리면 입력 중인 채로 둔다.
 * **대표 S0001 도 같은 시드 비밀번호를 쓴다** — 이 시드를 넣은 DB 에 실제 급여를 입력하려면 먼저 샘플 계정의 비밀번호를 바꾸거나
 * 사용 중지한다(`docs/hr-setup.md` 5-4).
 * 금액이 화면에 생기므로 E2E DB 에는 넣지 않는다(`history: true`). 근태 시연(M13) 뒤에 돈다.
 */
export const PAYROLL_SAMPLE_NOTE = "[샘플] 시연 급여";
const SAMPLE_PREFIX = "[샘플]";
export const PAYROLL_SAMPLE_BASIS = "[샘플] 시연용 숫자 — 계산한 값이 아님";

/** [샘플] 둥근 숫자. (사번, 지급 1, 지급 2, 공제) */
export const PAYROLL_SAMPLE_SLIPS: readonly (readonly [string, string, string, string])[] = [
  ["S2011", "2500000", "100000", "250000"],
  ["S2012", "2500000", "0", "240000"],
  ["S2002", "3000000", "200000", "320000"],
  ["S4002", "3000000", "100000", "310000"],
];

function previousMonth(date: string): string {
  const [y, m] = [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export async function seedDemoPayroll(db: Db, options: SeedOptions): Promise<void> {
  const D = options.startedOn;
  const month = previousMonth(D);
  const { from, to } = monthRange(month);
  const at = (time: string) => new Date(`${D}T${time}:00+09:00`);

  await db.transaction(async (tx) => {
    const existing = await tx.select({ id: payrollRun.id }).from(payrollRun).limit(1);
    if (existing.length > 0 || (await getPayrollOfficerIds(tx)).length > 0) return;

    const [ceoRow] = await tx
      .select({ id: appUser.id, role: appUser.role, isAdmin: appUser.isAdmin, employeeId: appUser.employeeId, isActive: appUser.isActive, name: employee.name })
      .from(appUser)
      .innerJoin(employee, eq(employee.id, appUser.employeeId))
      .where(eq(appUser.loginId, "S0001"));
    if (!ceoRow || ceoRow.role !== "ceo" || !ceoRow.isActive || !ceoRow.name.startsWith(SAMPLE_PREFIX)) return;
    const ceo: PayrollActor = { id: ceoRow.id, role: ceoRow.role, isAdmin: ceoRow.isAdmin, employeeId: ceoRow.employeeId, actingEmployeeId: null };

    const people = await tx.select().from(employee).where(inArray(employee.employeeNo, PAYROLL_SAMPLE_SLIPS.map((s) => s[0])));
    const targets = PAYROLL_SAMPLE_SLIPS.flatMap(([employeeNo, pay1, pay2, deduction]) => {
      const row = people.find((p) => p.employeeNo === employeeNo && p.name.startsWith(SAMPLE_PREFIX) && (p.resignedOn === null || p.resignedOn >= from));
      return row ? [{ row, pay1, pay2, deduction }] : [];
    });
    if (targets.length === 0) return;

    // 1) 지난달에 재직한 것으로 잡히지 않는 사람(기준일이 월말이면 근태 시연의 입사일 D-30 이 이번 달이다)은 입사일을 지난달 1일로 옮긴다
    for (const { row } of targets) {
      if (row.hiredOn === null || row.hiredOn <= to) continue;
      await saveEmployee(tx, {
        actor: { id: ceo.id, actingEmployeeId: null },
        now: at("08:40"),
        input: { id: row.id, employeeNo: row.employeeNo, name: row.name, departmentId: row.departmentId, jobTitle: row.jobTitle, status: row.status === "on_leave" ? "on_leave" : "active", hiredOn: from, phone: row.phone, email: row.email, isFieldWorker: row.isFieldWorker, note: row.note },
      });
    }

    // 2) 급여 월 → 명세 입력 → 확정(모두 대표. 급여 담당자는 지정하지 않는다)
    const run = await createPayrollRun(tx, { actor: ceo, month, payOn: `${D.slice(0, 7)}-10`, note: PAYROLL_SAMPLE_NOTE, today: D, now: at("09:00") });
    for (const { row, pay1, pay2, deduction } of targets) {
      const items = [
        { kind: "pay", label: "[샘플] 지급 항목 1", amount: pay1, basis: PAYROLL_SAMPLE_BASIS },
        ...(pay2 === "0" ? [] : [{ kind: "pay", label: "[샘플] 지급 항목 2", amount: pay2, basis: PAYROLL_SAMPLE_BASIS }]),
        { kind: "deduction", label: "[샘플] 공제 항목 1", amount: deduction, basis: PAYROLL_SAMPLE_BASIS },
      ];
      await savePayrollSlip(tx, { actor: ceo, input: { runId: run.id, employeeId: row.id, items, expectedNet: null, note: null }, now: at("09:10") });
    }
    try {
      await confirmPayrollRun(tx, { actor: ceo, runId: run.id, ackMissingOut: true, today: D, now: at("09:20") });
    } catch (error) {
      // 확정 조건(지난달의 승인 대기 휴가 등)에 걸리면 입력 중인 채로 둔다 — 화면에서 조건을 풀고 확정한다
      if (!(error instanceof UserError)) throw error;
      console.warn(`[시연 시드] ${month} 급여를 확정하지 못해 입력 중으로 둡니다: ${error.message}`);
    }
  });
}
