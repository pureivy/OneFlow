import { z } from "zod";
import { DEPARTMENT_FUNCTIONS } from "@/db/schema";
import {
  checkbox,
  codeText,
  optionalDate,
  optionalEmail,
  optionalId,
  optionalText,
  requiredDate,
  requiredId,
  requiredText,
} from "@/modules/master/validators";

export const departmentSchema = z.object({
  id: optionalId,
  code: codeText("부서 코드를 입력해 주세요."),
  name: requiredText(50, "부서명을 입력해 주세요."),
  function: z.enum(DEPARTMENT_FUNCTIONS, { error: "부서 기능을 선택해 주세요." }),
  sortOrder: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? 0 : v),
    z.coerce
      .number({ error: "정렬 순서는 숫자로 입력해 주세요." })
      .int("정렬 순서는 정수로 입력해 주세요.")
      .min(0, "정렬 순서는 0 이상이어야 합니다.")
      .max(9999, "정렬 순서는 9999 이하여야 합니다."),
  ),
});
export type DepartmentInput = z.infer<typeof departmentSchema>;

/** 화면에서 고를 수 있는 재직 상태. 퇴사는 별도 처리(resignSchema)로만 바뀐다. */
export const EDITABLE_EMPLOYEE_STATUSES = ["active", "on_leave"] as const;

export const employeeSchema = z.object({
  id: optionalId,
  employeeNo: codeText("사번을 입력해 주세요."),
  name: requiredText(50, "이름을 입력해 주세요."),
  departmentId: optionalId.transform((v) => v ?? null),
  jobTitle: optionalText(30),
  status: z.enum(EDITABLE_EMPLOYEE_STATUSES, { error: "재직 상태를 선택해 주세요." }).default("active"),
  hiredOn: optionalDate,
  phone: optionalText(30),
  email: optionalEmail,
  isFieldWorker: checkbox,
  note: optionalText(500),
});
export type EmployeeInput = z.infer<typeof employeeSchema>;

export const resignSchema = z.object({
  employeeId: requiredId("직원을 찾을 수 없습니다."),
  resignedOn: requiredDate("퇴사일을 입력해 주세요."),
});

export const pinSchema = z.object({
  employeeId: requiredId("직원을 찾을 수 없습니다."),
  pin: z.string({ error: "PIN을 입력해 주세요." }).regex(/^\d{4}$/, "PIN은 숫자 4자리여야 합니다."),
});

/** 직원 계정에 줄 수 있는 역할. 현장 단말(floor)은 직원 계정이 아니다. */
export const ACCOUNT_ROLES = ["ceo", "manager", "staff"] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

const accountRole = z.enum(ACCOUNT_ROLES, { error: "역할을 선택해 주세요." });

export const issueAccountSchema = z.object({
  employeeId: requiredId("직원을 찾을 수 없습니다."),
  role: accountRole,
  isAdmin: checkbox,
});

export const updateAccountSchema = z.object({
  userId: requiredId("계정을 찾을 수 없습니다."),
  role: accountRole,
  isAdmin: checkbox,
  isActive: checkbox,
});
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;

export const resetPasswordSchema = z.object({
  userId: requiredId("계정을 찾을 수 없습니다."),
});
