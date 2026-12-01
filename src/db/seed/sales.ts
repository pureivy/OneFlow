import { and, eq } from "drizzle-orm";
import { item, partner, partnerItemPrice } from "@/db/schema";
import type { Tx } from "@/lib/db";

/**
 * 기본 시드 — 발주·영업(M5 갈래 구역). base.ts 의 seedInTx 가 거래처·품목을 만든 뒤 같은 트랜잭션에서 부른다.
 *
 * - 거래처별 판매 단가: docs/plan.md 5절의 판매가(제품 1 = 30,000원)를 국내 [샘플] 거래처 A 에 둔다.
 * - 발주·영업 진행은 시드하지 않는다(시연용은 demo.ts 의 단계가 service 로 만든다).
 * - 멱등: (거래처, 품목)으로 찾아 없을 때만 넣는다. 이미 있는 행은 건드리지 않는다.
 */
export const SEED_PARTNER_ITEM_PRICES: { partnerCode: string; itemCode: string; unitPrice: string; note: string }[] = [
  { partnerCode: "C001", itemCode: "FG-001", unitPrice: "30000.00", note: "[샘플] 판매 단가" },
];

export async function seedSales(tx: Tx): Promise<void> {
  for (const price of SEED_PARTNER_ITEM_PRICES) {
    const [p] = await tx.select({ id: partner.id }).from(partner).where(eq(partner.code, price.partnerCode)).limit(1);
    const [i] = await tx.select({ id: item.id }).from(item).where(eq(item.code, price.itemCode)).limit(1);
    if (!p || !i) throw new Error(`시드 거래처·품목이 없습니다: ${price.partnerCode} / ${price.itemCode}`);
    const existing = await tx
      .select({ id: partnerItemPrice.id })
      .from(partnerItemPrice)
      .where(and(eq(partnerItemPrice.partnerId, p.id), eq(partnerItemPrice.itemId, i.id)))
      .limit(1);
    if (existing.length > 0) continue;
    await tx.insert(partnerItemPrice).values({ partnerId: p.id, itemId: i.id, unitPrice: price.unitPrice, note: price.note });
  }
}
