import type { Role } from "@/db/schema";

/**
 * 급여 금액을 볼 수 있는가(M14). **파생 규칙이 아니라 명시적 지정이다** — `lib/authz.ts`의 `PERMISSIONS`에 넣지 않는다
 * (규칙은 대표와 시스템 관리자를 자동으로 통과시키는데, 시스템 관리자는 급여를 보면 안 된다).
 *
 * - 대표(role === "ceo") 또는 `app_setting.payroll_officer_user_ids`(계정 id 배열)에 든 계정만 통과한다.
 * - **시스템 관리자(is_admin)·관리 부서장·`view_amount` 권한은 통과하지 않는다.** 부서 이동·승격으로도 생기지 않는다.
 * - 현장 단말과 비밀번호 변경 대상(mustChangePassword)은 항상 거부한다.
 * - 담당자 지정·해제와 마감 해제는 대표만 한다(`isPayrollOwner`).
 * 순수 함수다(import 가 타입뿐이라 클라이언트·단위 테스트가 그대로 쓴다). 담당자 목록은 `payroll-officers.ts`가 읽는다.
 */
export const PAYROLL_OFFICER_KEY = "payroll_officer_user_ids";

export type PayrollViewer = { id: number; role: Role; isAdmin?: boolean; mustChangePassword?: boolean; employeeId?: number | null };

/** 저장된 설정값 → 계정 id 목록. 모양이 맞지 않으면 빈 목록(닫힌 쪽으로 실패). */
export function parseOfficerIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0))].sort((a, b) => a - b);
}

export function canPayroll(user: PayrollViewer | null | undefined, officerIds: readonly number[]): boolean {
  if (!user || user.role === "floor" || user.mustChangePassword) return false;
  return user.role === "ceo" || officerIds.includes(user.id);
}

/** 담당자 지정·해제, 마감 해제: 대표만(시스템 관리자 불가) */
export function isPayrollOwner(user: PayrollViewer | null | undefined): boolean {
  return !!user && user.role === "ceo" && !user.mustChangePassword;
}

/** 급여 담당자는 본인의 명세를 입력·수정할 수 없다(대표만 예외) */
export function blockedOwnSlip(user: PayrollViewer, employeeId: number): boolean {
  return user.role !== "ceo" && user.employeeId !== null && user.employeeId !== undefined && user.employeeId === employeeId;
}
