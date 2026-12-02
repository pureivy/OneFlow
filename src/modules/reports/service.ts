import { and, eq, sql } from "drizzle-orm";
import { periodCostInput } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { parseDecimal, toAmount } from "@/lib/decimal";
import { UserError } from "@/lib/errors";

/**
 * 월 손익의 기타비용(period_cost_input) 쓰기. 영업이익 = 매출총이익 − Σ 그 달의 기타비용.
 * (달, 항목)당 1행이다: 같은 달·같은 항목을 다시 저장하면 금액·메모를 바꾼다(감사 기록에 전·후가 남는다).
 * Next API 를 쓰지 않는다(통합 테스트·시드가 직접 부른다).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

export type PeriodCostSaveInput = { /** 그 달의 1일 */ month: string; label: string; amount: string; note?: string | null };

export async function savePeriodCost(tx: Tx, args: { actor: Actor; input: PeriodCostSaveInput; now: Date }): Promise<{ id: number; created: boolean }> {
  const { actor, input, now } = args;
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(input.month)) throw new UserError("달을 선택해 주세요.");
  const label = input.label.trim();
  if (label === "") throw new UserError("항목 이름을 입력해 주세요.");
  const amount = parseDecimal(input.amount);
  if (amount === null || amount.lt(0)) throw new UserError("금액은 0 이상의 숫자로 입력해 주세요.");
  if (!amount.round(2, 0).eq(amount)) throw new UserError("금액은 소수 둘째 자리까지 입력할 수 있습니다.");
  const note = input.note?.trim() || null;

  // 같은 (달, 항목)의 동시 저장이 유니크 위반으로 끝나지 않게 직렬화한다.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`period_cost_input:${input.month}:${label}`}))`);
  const [before] = await tx.select().from(periodCostInput).where(and(eq(periodCostInput.periodMonth, input.month), eq(periodCostInput.label, label))).for("update").limit(1);
  if (!before) {
    const [created] = await tx.insert(periodCostInput).values({ periodMonth: input.month, label, amount: toAmount(amount), note, createdBy: actor.id, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "period_cost_input", entityId: created.id, after: created });
    return { id: created.id, created: true };
  }
  if (before.amount === toAmount(amount) && before.note === note) return { id: before.id, created: false };
  const [after] = await tx.update(periodCostInput).set({ amount: toAmount(amount), note, updatedAt: now }).where(eq(periodCostInput.id, before.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "period_cost_input", entityId: after.id, before, after });
  return { id: after.id, created: false };
}

/** 기타비용 항목을 지운다. 지운 행은 감사 로그의 before 에 남는다. */
export async function deletePeriodCost(tx: Tx, args: { actor: Actor; id: number }): Promise<void> {
  const [before] = await tx.select().from(periodCostInput).where(eq(periodCostInput.id, args.id)).for("update").limit(1);
  if (!before) throw new UserError("기타비용 항목을 찾을 수 없습니다. 이미 지웠을 수 있습니다.");
  await tx.delete(periodCostInput).where(eq(periodCostInput.id, before.id));
  await writeAudit(tx, { actor: args.actor, action: "delete", entityTable: "period_cost_input", entityId: before.id, before });
}
