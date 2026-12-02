import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { payrollRun } from "@/db/schema";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";

/**
 * 근태 마감(M14): **급여가 확정된 달의 근태는 고칠 수 없다.**
 *
 * 날짜가 걸린 모든 근태·휴가 쓰기(출퇴근·정정·휴가·연차 부여·회사 휴일·근무 형태·근태 설정)는 service 에서 이 함수를 부른다
 * (`tests/unit/hr-period-lock.test.ts`가 hr 의 모든 `*-service.ts` 쓰기 함수가 부르는지, 그리고 **다른 잠금보다 먼저** 부르는지 고정한다).
 *
 * 잠금: 급여 확정·마감 해제는 `pg_advisory_xact_lock(hashtext('payroll'))`(exclusive)를 잡고, 근태 쓰기는 같은 키의 **shared** 잠금을
 * 잡은 뒤 새 문장으로 급여 월의 상태를 읽는다. 그래서 ① 확정이 근태 요약을 얼리는 동안 근태가 바뀌지 않고 ② 확정이 커밋되기 전에
 * 시작한 근태 쓰기는 확정을 기다렸다가 거부된다.
 * **이 shared 잠금은 그 트랜잭션의 첫 잠금이어야 한다.** 마감 해제는 exclusive 잠금을 쥔 채 명세 줄을 복사하는데(INSERT 의 FK 확인이
 * 직원 행에 `FOR KEY SHARE`를 건다), 직원 행을 `FOR UPDATE`로 쥔 근태 쓰기가 뒤늦게 shared 잠금을 기다리면 서로 교착한다.
 * 날짜를 아직 모르는 쓰기(퇴근, 휴가 승인·취소, 삭제류)는 맨 앞에서 `assertAttendanceOpen(tx, [])`로 잠금만 먼저 잡고,
 * 대상 행을 읽은 뒤 날짜와 함께 한 번 더 부른다(advisory 잠금은 같은 트랜잭션에서 다시 잡아도 된다).
 *
 * @param dates 이번 쓰기가 닿는 날짜들("YYYY-MM-DD"). null·undefined 는 건너뛴다.
 * @param mode  "points"(기본) = 적힌 날짜 각각. "range" = 가장 이른 날 ~ 가장 늦은 날의 기간 전체(휴가처럼 기간인 것 —
 *              양 끝은 열려 있어도 가운데 달이 확정됐으면 거부한다). "from" = 가장 이른 날부터 그 뒤 전부(근무 형태처럼
 *              적용 시작일 뒤의 모든 날의 판정을 바꾸는 것).
 */
export type LockMode = "points" | "range" | "from";

export const PAYROLL_LOCK_KEY = "payroll";

export function attendanceLockedMessage(payMonth: string): string {
  return `${Number(payMonth.slice(5, 7))}월은 급여가 확정되어 근태를 고칠 수 없습니다. 대표에게 마감 해제를 요청하세요.`;
}

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

export async function assertAttendanceOpen(tx: Tx, dates: readonly (string | null | undefined)[], mode: LockMode = "points"): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${PAYROLL_LOCK_KEY}))`);
  const given = dates.filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (given.length === 0) return;
  const months = [...new Set(given.map(monthStart))];
  const condition =
    mode === "points"
      ? inArray(payrollRun.payMonth, months)
      : mode === "range"
        ? and(gte(payrollRun.payMonth, months[0]), lte(payrollRun.payMonth, months[months.length - 1]))
        : gte(payrollRun.payMonth, months[0]);
  // 잠금을 잡은 뒤의 새 문장이라 그 사이 커밋된 확정이 보인다(READ COMMITTED)
  const [locked] = await tx
    .select({ payMonth: payrollRun.payMonth })
    .from(payrollRun)
    .where(and(eq(payrollRun.status, "confirmed"), condition))
    .orderBy(payrollRun.payMonth)
    .limit(1);
  if (locked) throw new UserError(attendanceLockedMessage(locked.payMonth));
}

/** 급여 확정·마감 해제가 잡는 exclusive 잠금(근태 쓰기 전체와 직렬화). 그 트랜잭션의 첫 잠금으로 잡는다. */
export async function lockPayrollExclusive(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${PAYROLL_LOCK_KEY}))`);
}
