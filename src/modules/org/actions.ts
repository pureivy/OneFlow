"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { now, seoulDate } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { setActiveSchema } from "@/modules/master/validators";
import {
  generateInitialPassword,
  issueAccount,
  reinstateEmployee,
  resetPassword,
  resignEmployee,
  saveDepartment,
  saveEmployee,
  setDepartmentActive,
  setEmployeePin,
  updateAccount,
} from "./service";
import {
  departmentSchema,
  employeeSchema,
  issueAccountSchema,
  pinSchema,
  resetPasswordSchema,
  resignSchema,
  updateAccountSchema,
} from "./validators";
import { reinstateSchema } from "./position-validators";

/** 발급·재설정 직후 화면에 한 번만 보여 줄 임시 비밀번호 */
export type IssuedPassword = { loginId: string; initialPassword: string };

export async function saveDepartmentAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = departmentSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveDepartment(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "부서를 저장했습니다." };
  });
}

export async function setDepartmentActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setDepartmentActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}

export async function saveEmployeeAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = employeeSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveEmployee(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "직원을 저장했습니다." };
  });
}

export async function resignEmployeeAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = resignSchema.parse(formToObject(formData));
    const at = await now();
    // 계정이 있는 직원의 퇴사는 계정을 끄는 일이라 user.manage 가 더 필요하다(service 가 대상을 보고 판단한다).
    const canManageUsers = can(user, "user.manage");
    await withTx((tx) => resignEmployee(tx, { actor: user, canManageUsers, ...input, today: seoulDate(at), now: at }));
    revalidatePath("/master");
    revalidatePath("/duties", "layout");
    return { ok: true, message: "퇴사 처리했습니다." };
  });
}

/**
 * 퇴사 처리를 되돌린다(재직으로). 계정은 꺼진 채로 두고, 다시 켜는 것은 계정 관리(updateAccountAction, user.manage)로 한다.
 * 끝난 직무 배정은 되살리지 않는다(/duties 에서 다시 지정).
 */
export async function reinstateEmployeeAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = reinstateSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => reinstateEmployee(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    revalidatePath("/duties", "layout");
    return {
      ok: true,
      message: result.hasInactiveAccount ? "재직으로 되돌렸습니다. 로그인 계정은 꺼져 있습니다." : "재직으로 되돌렸습니다.",
    };
  });
}

export async function setEmployeePinAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = pinSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setEmployeePin(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "PIN을 설정했습니다." };
  });
}

/** 대표가 아닌 사람이 계정의 비밀번호를 정했을 때 덧붙이는 안내(급여 M14 — `payroll-officers.ts`의 명세 열람 보류) */
const SLIP_HELD_NOTE = "이 계정은 대표가 급여 › 담당자에서 허용할 때까지 급여명세서를 볼 수 없습니다(대표에게 알림이 갔습니다).";

export async function issueAccountAction(
  _prev: ActionResult<IssuedPassword> | null,
  formData: FormData,
): Promise<ActionResult<IssuedPassword>> {
  return runAction<IssuedPassword>(async () => {
    const user = await requireActionUser("user.manage");
    const input = issueAccountSchema.parse(formToObject(formData));
    const at = await now();
    const initialPassword = generateInitialPassword();
    const { loginId, slipViewHeld } = await withTx((tx) => issueAccount(tx, { actor: user, ...input, password: initialPassword, now: at }));
    revalidatePath("/master");
    return { ok: true, message: slipViewHeld ? `계정을 발급했습니다. ${SLIP_HELD_NOTE}` : "계정을 발급했습니다.", data: { loginId, initialPassword } };
  });
}

export async function updateAccountAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("user.manage");
    const input = updateAccountSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => updateAccount(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "계정을 저장했습니다." };
  });
}

export async function resetPasswordAction(
  _prev: ActionResult<IssuedPassword> | null,
  formData: FormData,
): Promise<ActionResult<IssuedPassword>> {
  return runAction<IssuedPassword>(async () => {
    const user = await requireActionUser("user.manage");
    const input = resetPasswordSchema.parse(formToObject(formData));
    const at = await now();
    const initialPassword = generateInitialPassword();
    const { loginId, payrollOfficerRevoked, slipViewHeld } = await withTx((tx) => resetPassword(tx, { actor: user, userId: input.userId, password: initialPassword, now: at }));
    revalidatePath("/master");
    if (payrollOfficerRevoked || slipViewHeld) revalidatePath("/payroll");
    const notes = [...(payrollOfficerRevoked ? ["이 계정의 급여 담당자 지정이 해제되었습니다(대표가 다시 지정합니다)."] : []), ...(slipViewHeld ? [SLIP_HELD_NOTE] : [])];
    return { ok: true, message: ["비밀번호를 재설정했습니다.", ...notes].join(" "), data: { loginId, initialPassword } };
  });
}
