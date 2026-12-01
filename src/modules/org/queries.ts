import { and, asc, eq, ne, sql, type SQL } from "drizzle-orm";
import { appUser, department, employee, type EmployeeStatus } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { searchCondition, type ActiveFilter } from "@/modules/master/filters";
import { listCurrentPositionsByEmployee } from "./position-queries";

/**
 * 부서·직원 마스터 조회(/master). 비밀 컬럼(password_hash, pin_hash)은 select 하지 않는다.
 * 금액 컬럼은 없다.
 */
export type DepartmentFilter = { q?: string; status?: ActiveFilter };

export async function searchDepartments(filter: DepartmentFilter = {}, db: DbOrTx = getDb()) {
  const conditions: (SQL | undefined)[] = [searchCondition(filter.q, [department.code, department.name])];
  if (filter.status === "active") conditions.push(eq(department.isActive, true));
  if (filter.status === "inactive") conditions.push(eq(department.isActive, false));
  return db
    .select({
      id: department.id,
      code: department.code,
      name: department.name,
      function: department.function,
      sortOrder: department.sortOrder,
      isActive: department.isActive,
    })
    .from(department)
    .where(and(...conditions))
    .orderBy(asc(department.sortOrder), asc(department.code));
}
export type DepartmentRow = Awaited<ReturnType<typeof searchDepartments>>[number];

/** 폼의 부서 선택지 */
export async function listDepartmentOptions(db: DbOrTx = getDb()) {
  return db
    .select({ id: department.id, name: department.name, isActive: department.isActive })
    .from(department)
    .orderBy(asc(department.sortOrder), asc(department.code));
}
export type DepartmentOption = Awaited<ReturnType<typeof listDepartmentOptions>>[number];

export const EMPLOYEE_STATUS_FILTERS = ["all", "current", "active", "on_leave", "resigned"] as const;
export type EmployeeStatusFilter = (typeof EMPLOYEE_STATUS_FILTERS)[number];

export type EmployeeFilter = { q?: string; status?: EmployeeStatusFilter; departmentId?: number | null };

export async function searchEmployees(filter: EmployeeFilter = {}, db: DbOrTx = getDb()) {
  const conditions: (SQL | undefined)[] = [searchCondition(filter.q, [employee.employeeNo, employee.name])];
  const status = filter.status ?? "all";
  if (status === "current") conditions.push(ne(employee.status, "resigned" satisfies EmployeeStatus));
  else if (status !== "all") conditions.push(eq(employee.status, status));
  if (filter.departmentId) conditions.push(eq(employee.departmentId, filter.departmentId));

  const rows = await db
    .select({
      id: employee.id,
      employeeNo: employee.employeeNo,
      name: employee.name,
      departmentId: employee.departmentId,
      departmentName: department.name,
      jobTitle: employee.jobTitle,
      status: employee.status,
      hiredOn: employee.hiredOn,
      resignedOn: employee.resignedOn,
      phone: employee.phone,
      email: employee.email,
      isFieldWorker: employee.isFieldWorker,
      hasPin: sql<boolean>`${employee.pinHash} is not null`,
      note: employee.note,
      accountId: appUser.id,
      accountRole: appUser.role,
      accountIsAdmin: appUser.isAdmin,
      accountIsActive: appUser.isActive,
      accountMustChangePassword: appUser.mustChangePassword,
    })
    .from(employee)
    .leftJoin(department, eq(employee.departmentId, department.id))
    .leftJoin(appUser, eq(appUser.employeeId, employee.id))
    .where(and(...conditions))
    .orderBy(asc(employee.employeeNo));
  // 지금 맡고 있는 직무(직원 패널의 "담당 직무"와 퇴사 처리 안내에 쓴다)
  const positions = await listCurrentPositionsByEmployee(db);
  return rows.map((row) => ({ ...row, positions: positions.get(row.id) ?? [] }));
}
export type EmployeeRow = Awaited<ReturnType<typeof searchEmployees>>[number];
