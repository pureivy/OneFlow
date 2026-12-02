import { can, canForDepartment, type AuthUser } from "@/lib/authz";

/**
 * 근태·휴가의 "누가 누구 것을" 규칙(순수 함수. 화면의 버튼 노출과 service 의 검사가 같은 함수를 쓴다).
 *
 * - 본인 것은 스스로 승인·대리 등록·부여할 수 없다. **대표도 예외가 아니다**(대표의 휴가는 관리 부서장이 승인하고,
 *   대표의 연차는 관리 담당이 부여한다). 시스템 관리자(is_admin)도 본인 것은 못 한다.
 *   대표 예외는 근태 **정정**에만 있다(`attendance-service.ts`의 `correctAttendance`·`deleteAttendance`가 따로 검사한다).
 * - 휴가 승인·반려: 대표·시스템 관리자, 관리 부서장(hr.settings 와 같은 범위), 그 직원 부서의 부서장(attendance.team + 자기 부서).
 *   그래서 부서장의 휴가는 대표·관리 부서장이, 관리 부서장의 휴가는 대표가, 대표의 휴가는 관리 부서장(·시스템 관리자)이 승인한다.
 * - 휴가 대리 등록: 승인 권한자 + 관리 담당(hr.manage. 관리 직원 포함 — 현장직은 계정이 없어 이 길이 주 경로다).
 * - 휴가 사유 열람: 본인, 그 건의 승인 권한자(= 대표, 관리 부서장, 그 부서의 부서장). **관리 직원은 보지 못한다.**
 */
export type HrViewer = AuthUser & { employeeId: number | null; departmentId: number | null };
export type HrTarget = { employeeId: number; departmentId: number | null };

export function isSelf(viewer: HrViewer, target: Pick<HrTarget, "employeeId">): boolean {
  return viewer.employeeId !== null && viewer.employeeId === target.employeeId;
}

/** 본인 것(휴가 승인·대리 등록·취소, 연차 부여)을 스스로 처리하는 것을 막는다. 대표도 예외가 아니다 */
export function blockedAsSelf(viewer: HrViewer, target: Pick<HrTarget, "employeeId">): boolean {
  return isSelf(viewer, target);
}

export function canDecideLeave(viewer: HrViewer, target: HrTarget): boolean {
  if (viewer.role === "floor" || blockedAsSelf(viewer, target)) return false;
  if (viewer.role === "ceo" || viewer.isAdmin) return true;
  if (can(viewer, "hr.settings")) return true;
  return canForDepartment(viewer, "attendance.team", target.departmentId);
}

export function canRegisterLeave(viewer: HrViewer, target: HrTarget): boolean {
  if (viewer.role === "floor" || blockedAsSelf(viewer, target)) return false;
  return can(viewer, "hr.manage") || canDecideLeave(viewer, target);
}

export function canSeeLeaveReason(viewer: HrViewer, target: HrTarget): boolean {
  if (viewer.role === "floor") return false;
  if (isSelf(viewer, target)) return true;
  if (viewer.role === "ceo" || viewer.isAdmin || can(viewer, "hr.settings")) return true;
  return canForDepartment(viewer, "attendance.team", target.departmentId);
}

/** 근태를 볼 수 있는 범위: 관리 담당·대표 = 전 직원, 부서장 = 자기 부서, 그 밖 = 본인 */
export type AttendanceScope = { kind: "all" } | { kind: "department"; departmentId: number } | { kind: "self"; employeeId: number } | { kind: "none" };

export function attendanceScopeFor(viewer: HrViewer): AttendanceScope {
  if (viewer.role === "floor") return { kind: "none" };
  if (can(viewer, "hr.manage")) return { kind: "all" };
  if (viewer.role === "manager" && viewer.departmentId !== null && can(viewer, "attendance.team")) return { kind: "department", departmentId: viewer.departmentId };
  if (viewer.employeeId !== null) return { kind: "self", employeeId: viewer.employeeId };
  return { kind: "none" };
}

/** 부서 근태 탭을 볼 수 있는가(부서장 또는 관리 담당) */
export function canViewTeam(viewer: HrViewer): boolean {
  const scope = attendanceScopeFor(viewer);
  return scope.kind === "all" || scope.kind === "department";
}
