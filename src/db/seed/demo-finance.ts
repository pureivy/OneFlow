import { asc, eq, sql } from "drizzle-orm";
import { appUser, item, partner, periodCostInput, purchaseInvoice, purchaseOrder, purchaseReceipt, salesInvoice } from "@/db/schema";
import { addDays } from "@/lib/clock";
import type { Db } from "@/lib/db";
import { createPurchaseOrder } from "@/modules/finance/purchase-service";
import { createPayment } from "@/modules/finance/service";
import { monthStartOf } from "@/modules/reports/period";
import { savePeriodCost } from "@/modules/reports/service";
import type { SeedOptions } from "./base";

/**
 * 시연 시드 — 재무(M10). 최근 30일 이력(demo-history.ts) 위에 얹는다: 이력의 출고 확정·구매 입고가 이미 매출·매입을
 * 만들어 두었으므로(출고 확정 → 매출, 단가 있는 입고 → 매입), 여기서는 입금·지급과 진행 중인 구매발주만 **service 로** 더한다.
 *
 *   D-25  지급: 공급처 C 에 첫 구매 입고(D-30)의 매입 합계 전액
 *   D-20  입금: 거래처 A 에서 첫 매출(D-24 출고)의 합계 전액
 *   D-3   구매발주 1: 공급처 C × 원재료 A 400kg(단가 4,000, 입고 예정 D+3). 아직 입고 전 → 재고·매입은 그대로
 *   D     기타비용(M11): D 가 든 달에 [샘플] 기타비용 1(500,000) · [샘플] 기타비용 2(300,000) → /reports 월 손익의 영업이익
 *
 * 그 결과 미수금·미지급금이 0 이 아닌 잔액으로 남는다(2차 출고·부분출고의 매출, 2차 입고의 매입).
 * 금액은 지어내지 않고 이력이 만든 문서에서 읽는다. 멱등: 표식 메모의 구매발주가 있으면 입금·지급·구매발주를 건너뛴다.
 * 기타비용은 **자기 표식**(`COST_MARKER_LABEL` 항목이 어느 달에든 있는가)을 따로 본다: M11 전에 시연 시드를 넣은 DB 에
 * 다시 돌려도 기타비용이 들어가고, 이미 있으면(사람이 금액을 고쳤더라도) 건드리지 않는다. 표식이 달과 무관해서 달이 바뀐 뒤
 * 다시 돌려도 새 달에 또 넣지 않는다.
 * 이력 단계와 같이 E2E DB 에는 넣지 않는다(`history: true`).
 */
export const FINANCE_MARKER_NOTE = "[샘플] 시연 이력 구매발주 1";
export const COST_MARKER_LABEL = "[샘플] 기타비용 1";
const DEMO_COSTS = [[COST_MARKER_LABEL, "500000"], ["[샘플] 기타비용 2", "300000"]] as const;

export async function seedDemoFinance(db: Db, options: SeedOptions): Promise<void> {
  const D = options.startedOn;
  const day = (offset: number) => addDays(D, offset);
  const at = (offset: number, time: string) => new Date(`${day(offset)}T${time}:00+09:00`);

  await db.transaction(async (tx) => {
    const one = async (table: typeof appUser | typeof partner | typeof item, column: typeof appUser.loginId | typeof partner.code | typeof item.code, value: string): Promise<number> => {
      const [row] = await tx.select({ id: table.id }).from(table).where(eq(column, value)).limit(1);
      if (!row) throw new Error(`재무 시연 시드에 필요한 기본 시드가 없습니다: ${value}`);
      return row.id;
    };
    const admin = { id: await one(appUser, appUser.loginId, "S4001") };
    const customerA = await one(partner, partner.code, "C001");
    const supplier = await one(partner, partner.code, "V001");
    const rawA = await one(item, item.code, "RM-001");

    // 월 손익의 기타비용(M11). 항목 이름·금액 모두 표시용 [샘플] 값이다. 자기 표식으로 멱등(위 주석).
    const costMarker = await tx.select({ id: periodCostInput.id }).from(periodCostInput).where(eq(periodCostInput.label, COST_MARKER_LABEL)).limit(1);
    if (costMarker.length === 0) {
      for (const [label, amount] of DEMO_COSTS) {
        await savePeriodCost(tx, { actor: admin, input: { month: monthStartOf(D), label, amount, note: null }, now: at(0, "09:00") });
      }
    }

    const marker = await tx.select({ id: purchaseOrder.id }).from(purchaseOrder).where(eq(purchaseOrder.note, FINANCE_MARKER_NOTE)).limit(1);
    if (marker.length > 0) return;

    // 첫 구매 입고(같은 입고번호의 줄 전부)의 매입 합계 → 지급
    const [firstReceipt] = await tx.select({ receiptNo: purchaseReceipt.receiptNo }).from(purchaseReceipt).where(eq(purchaseReceipt.partnerId, supplier)).orderBy(asc(purchaseReceipt.id)).limit(1);
    if (firstReceipt) {
      const [paid] = await tx
        .select({ total: sql<string | null>`sum(${purchaseInvoice.totalAmount})::text` })
        .from(purchaseInvoice)
        .innerJoin(purchaseReceipt, eq(purchaseReceipt.id, purchaseInvoice.purchaseReceiptId))
        .where(eq(purchaseReceipt.receiptNo, firstReceipt.receiptNo));
      if (paid?.total) await createPayment(tx, { actor: admin, input: { partnerId: supplier, direction: "out", amount: paid.total, paidOn: day(-25), method: "계좌이체", note: "[샘플] 시연 이력 지급 1" }, today: day(-25), now: at(-25, "15:00") });
    }
    // 첫 매출의 합계 → 입금
    const [firstSale] = await tx.select({ total: salesInvoice.totalAmountKrw }).from(salesInvoice).where(eq(salesInvoice.partnerId, customerA)).orderBy(asc(salesInvoice.id)).limit(1);
    if (firstSale) await createPayment(tx, { actor: admin, input: { partnerId: customerA, direction: "in", amount: firstSale.total, paidOn: day(-20), method: "계좌이체", note: "[샘플] 시연 이력 입금 1" }, today: day(-20), now: at(-20, "15:00") });

    await createPurchaseOrder(tx, {
      actor: admin,
      input: { partnerId: supplier, orderedOn: day(-3), expectedOn: day(3), note: FINANCE_MARKER_NOTE, lines: [{ itemId: rawA, qty: "400", unitPrice: "4000" }] },
      canSetPrice: true,
      today: day(-3),
      now: at(-3, "10:00"),
    });
  });
}
