"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now, seoulDate } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { setActiveSchema } from "@/modules/master/validators";
import {
  createDirective,
  createTask,
  deleteTask,
  saveDailyReport,
  savePeriodPlan,
  saveRecurringTemplate,
  setRecurringTemplateActive,
  setTaskDone,
} from "./task-service";
import { dailyReportSchema, directiveSchema, periodPlanSchema, recurringTemplateSchema, taskDoneSchema, taskIdSchema, taskSchema } from "./task-validators";

/**
 * 업무 액션(/today, /tasks, 직무 상세의 정기업무). 진입 권한은 task.do(사무 전원) 또는 task.assign(대표·부서장)이고,
 * "내가 맡은 직무만"·"자기 부서만"은 대상을 알게 된 뒤 service 가 검사한다.
 */
function revalidateWork(): void {
  revalidatePath("/today");
  revalidatePath("/tasks");
  revalidatePath("/dashboard");
}

/** /today 의 한 줄 추가 */
export async function addTaskAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.do");
    const input = taskSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => createTask(tx, { actor: user, input, today: seoulDate(at), now: at }));
    revalidateWork();
    return { ok: true, message: "업무를 추가했습니다." };
  });
}

/** 완료 / 완료 취소(한 번 누르기) */
export async function toggleTaskAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.do");
    const input = taskDoneSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setTaskDone(tx, { actor: user, taskId: input.id, done: input.done, today: seoulDate(at), now: at }));
    revalidateWork();
    return { ok: true };
  });
}

export async function deleteTaskAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.do");
    const { id } = taskIdSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => deleteTask(tx, { actor: user, taskId: id, today: seoulDate(at) }));
    revalidateWork();
    return { ok: true, message: "업무를 삭제했습니다." };
  });
}

/** 업무지시. 직무는 같은 이름(positionIds)의 여러 값으로 온다. */
export async function createDirectiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.assign");
    const input = directiveSchema.parse({
      ...formToObject(formData),
      positionIds: formData.getAll("positionIds").filter((v): v is string => typeof v === "string" && v !== ""),
    });
    const at = await now();
    const result = await withTx((tx) => createDirective(tx, { actor: user, input, today: seoulDate(at), now: at }));
    revalidateWork();
    revalidatePath("/", "layout");
    return { ok: true, message: `직무 ${result.taskIds.length}곳에 업무를 지시했습니다.` };
  });
}

/** 오늘의 업무일지 저장(본인) */
export async function saveDailyReportAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.do");
    const input = dailyReportSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveDailyReport(tx, { actor: user, input, workDate: seoulDate(at), now: at }));
    revalidateWork();
    return { ok: true, message: "업무일지를 저장했습니다." };
  });
}

/** 주간·월간 목표·실적 메모 */
export async function savePeriodPlanAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.do");
    const input = periodPlanSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => savePeriodPlan(tx, { actor: user, input, now: at }));
    revalidatePath("/tasks");
    return { ok: true, message: "메모를 저장했습니다." };
  });
}

export async function saveRecurringTemplateAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.assign");
    const input = recurringTemplateSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveRecurringTemplate(tx, { actor: user, input, today: seoulDate(at), now: at }));
    revalidatePath("/duties", "layout");
    revalidateWork();
    return { ok: true, message: "정기업무를 저장했습니다." };
  });
}

export async function setRecurringTemplateActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("task.assign");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setRecurringTemplateActive(tx, { actor: user, ...input, today: seoulDate(at), now: at }));
    revalidatePath("/duties", "layout");
    revalidateWork();
    return { ok: true, message: input.isActive ? "정기업무를 다시 사용합니다." : "정기업무를 사용 중지했습니다." };
  });
}
