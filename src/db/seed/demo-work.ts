import { and, eq } from "drizzle-orm";
import { appUser, department, employee, position, task } from "@/db/schema";
import { addDays } from "@/lib/clock";
import type { Db, Tx } from "@/lib/db";
import type { WorkActor } from "@/modules/work/service";
import { createDirective, createTask, saveDailyReport, savePeriodPlan, setTaskDone } from "@/modules/work/task-service";
import { monthStartOf } from "@/modules/work/recurrence";
import type { SeedOptions } from "./base";

/**
 * 시연 시드 — M3 업무. /today·/tasks·현황판이 비어 보이지 않게 최근 업무·업무지시·업무일지를 조금 넣는다.
 * 전부 [샘플] 이고 service 를 거쳐 만든다(감사 로그·알림도 실제처럼 생긴다).
 *
 * - 기준일은 시드의 시작일(SeedOptions.startedOn). "어제"는 그 전날이다. 직무 배정이 시작일부터라
 *   "어제" 업무도 권한 판단(today 인자)은 시작일로 하고, 기한·완료 시각만 어제로 넣는다.
 * - 멱등: 표식 업무(MARKER_TITLE)가 이미 있으면 아무것도 하지 않는다. 시각은 모두 시작일에서 계산해 넘긴다
 *   (다시 실행해도 한 글자도 바뀌지 않아야 한다 — tests/integration/seed.test.ts).
 * - 정기업무가 만드는 업무는 넣지 않는다(화면에 들어올 때 ensureDailyJobs 가 만든다).
 */
const MARKER_TITLE = "[샘플] 연말 재고 실사 준비";

async function actorOf(tx: Tx, loginId: string): Promise<WorkActor & { id: number }> {
  const [row] = await tx
    .select({
      id: appUser.id,
      role: appUser.role,
      isAdmin: appUser.isAdmin,
      employeeId: appUser.employeeId,
      departmentId: employee.departmentId,
      departmentFunction: department.function,
    })
    .from(appUser)
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(eq(appUser.loginId, loginId))
    .limit(1);
  if (!row) throw new Error(`시드 계정이 없습니다: ${loginId}`);
  return { ...row, departmentId: row.departmentId ?? null, departmentFunction: row.departmentFunction ?? null };
}

export async function seedDemoWork(db: Db, options: SeedOptions): Promise<void> {
  const today = options.startedOn;
  const yesterday = addDays(today, -1);
  const at = (date: string, time: string) => new Date(`${date}T${time}+09:00`);

  await db.transaction(async (tx) => {
    const marker = await tx.select({ id: task.id }).from(task).where(and(eq(task.title, MARKER_TITLE), eq(task.source, "directive"))).limit(1);
    if (marker.length > 0) return;

    const positions = await tx.select({ id: position.id, code: position.code, departmentId: position.departmentId }).from(position);
    const pos = (code: string) => {
      const found = positions.find((p) => p.code === code);
      if (!found) throw new Error(`시드 직무가 없습니다: ${code}`);
      return found;
    };
    const ceo = await actorOf(tx, "S0001");
    const salesHead = await actorOf(tx, "S1001");
    const salesStaff = await actorOf(tx, "S1002");
    const productionStaff = await actorOf(tx, "S2002");

    // 어제: 영업 직원이 한 일 2건(1건 완료, 1건은 못 끝내 오늘로 이월) + 업무일지
    const done = await createTask(tx, {
      actor: salesStaff,
      input: { positionId: pos("P10-01").id, title: "[샘플] 거래처 문의 회신", description: null, dueOn: yesterday },
      today,
      now: at(yesterday, "09:10:00"),
    });
    await setTaskDone(tx, { actor: salesStaff, taskId: done, done: true, today, now: at(yesterday, "16:30:00") });
    await createTask(tx, {
      actor: salesStaff,
      input: { positionId: pos("P10-01").id, title: "[샘플] 견적서 초안 작성", description: "[샘플] 어제 끝내지 못해 이월된 업무", dueOn: yesterday },
      today,
      now: at(yesterday, "09:20:00"),
    });
    await saveDailyReport(tx, {
      actor: salesStaff,
      input: { content: null, issuesText: null, tomorrowText: "[샘플] 견적서 초안 마무리", isHighlight: false },
      workDate: yesterday,
      now: at(yesterday, "17:50:00"),
    });
    // 어제: 생산 직원의 특이사항(주요 업무보고로 올림 → 부서장·대표 현황판)
    await saveDailyReport(tx, {
      actor: productionStaff,
      input: { content: null, issuesText: "[샘플] 포장 설비 소음이 있어 점검을 요청했습니다.", tomorrowText: null, isHighlight: true },
      workDate: yesterday,
      now: at(yesterday, "17:40:00"),
    });

    // 오늘: 대표의 업무지시(생산·물류 담당에게 한 번에) → 받는 사람에게 알림
    await createDirective(tx, {
      actor: ceo,
      input: { title: MARKER_TITLE, description: "[샘플] 창고별 재고 목록을 미리 정리해 주세요.", dueOn: addDays(today, 2), positionIds: [pos("P20-01").id, pos("P30-01").id] },
      today,
      now: at(today, "08:30:00"),
    });
    // 오늘: 영업 직원이 직접 추가한 할 일, 영업팀의 월간 목표 메모
    await createTask(tx, {
      actor: salesStaff,
      input: { positionId: pos("P10-01").id, title: "[샘플] 주간 회의 자료 준비", description: null, dueOn: today },
      today,
      now: at(today, "08:40:00"),
    });
    await savePeriodPlan(tx, {
      actor: salesHead,
      input: {
        scope: "department",
        departmentId: pos("P10-00").departmentId,
        periodType: "month",
        periodStart: monthStartOf(today),
        goalsText: "[샘플] 이번 달 부서 목표 메모",
        resultText: null,
      },
      now: at(today, "08:45:00"),
    });
  });
}
