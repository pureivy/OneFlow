import { e2eQuery } from "./helpers";
import { cleanupHr } from "./hr-helpers";

/**
 * M14 급여 E2E 의 정리. E2E DB 에는 급여 자료가 없다(시연 시드의 급여 단계는 E2E 에서 뺀다).
 * 한 번 확정된 급여 월은 화면에서 지울 수 없고 얼어 있는 명세 줄은 트리거가 지킨다 — 정리는 트리거를 잠깐 끄고 SQL 로 지운다
 * (`docs/hr-setup.md`의 파기 절차와 같은 방법). 담당자 지정·급여 알림·근태 자료도 지우고 시계를 되돌린다.
 */
export async function cleanupPayroll(): Promise<void> {
  await e2eQuery("alter table payroll_slip disable trigger payroll_slip_frozen");
  try {
    await e2eQuery("delete from payroll_slip");
    await e2eQuery("delete from payroll_run");
  } finally {
    await e2eQuery("alter table payroll_slip enable trigger payroll_slip_frozen");
  }
  await e2eQuery("delete from app_setting where key = 'payroll_officer_user_ids'");
  await e2eQuery("delete from notification where kind = 'payroll'");
  // 급여대장 내려받기에서 일부러 틀린 비밀번호의 실패 횟수
  await e2eQuery("update app_user set failed_login_count = 0, locked_until = null where failed_login_count <> 0 or locked_until is not null");
  await cleanupHr();
}

export async function slipIdOf(employeeNo: string, revision: number): Promise<number> {
  const [row] = await e2eQuery<{ id: number }>("select s.id from payroll_slip s join employee e on e.id = s.employee_id where e.employee_no = $1 and s.revision = $2", [employeeNo, revision]);
  if (!row) throw new Error(`명세를 찾을 수 없습니다: ${employeeNo} ${revision}차`);
  return row.id;
}
