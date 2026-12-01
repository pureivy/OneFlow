import { eq } from "drizzle-orm";
import { appUser, item, partner, position, salesOrder } from "@/db/schema";
import { addDays } from "@/lib/clock";
import type { Db } from "@/lib/db";
import { createOrder, saveLead } from "@/modules/orders/service";
import type { SeedOptions } from "./base";

/**
 * 시연 시드 — M5 발주. /orders 와 현황판의 발주 패널이 비어 보이지 않게 [샘플] 발주 1건과 영업 진행 2건을 service 로 넣는다.
 *
 * - 발주는 해외 거래처 B × 제품 2(FG-002) 5박스다. 제품 2 의 가용재고(20) 안이라 필요수량은 0 이고,
 *   docs/plan.md 5절 시나리오가 쓰는 제품 1(가용 120)의 숫자를 건드리지 않는다. 납기는 시작일 + 21일이라 처음에는 주의 목록에 뜨지 않는다.
 * - 멱등: 표식 메모의 발주가 이미 있으면 아무것도 하지 않는다. 시각은 모두 시작일에서 계산한다(tests/integration/seed.test.ts).
 */
const MARKER_NOTE = "[샘플] 시연 발주";

export async function seedDemoOrders(db: Db, options: SeedOptions): Promise<void> {
  const today = options.startedOn;
  const now = new Date(`${today}T10:00:00+09:00`);

  await db.transaction(async (tx) => {
    const marker = await tx.select({ id: salesOrder.id }).from(salesOrder).where(eq(salesOrder.note, MARKER_NOTE)).limit(1);
    if (marker.length > 0) return;

    const [actor] = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, "S1001")).limit(1);
    const [overseas] = await tx.select({ id: partner.id }).from(partner).where(eq(partner.code, "C002")).limit(1);
    const [product] = await tx.select({ id: item.id }).from(item).where(eq(item.code, "FG-002")).limit(1);
    const [owner] = await tx.select({ id: position.id }).from(position).where(eq(position.code, "P10-01")).limit(1);
    if (!actor || !overseas || !product || !owner) throw new Error("시연 발주에 필요한 기본 시드(S1001, C002, FG-002, P10-01)가 없습니다.");

    await createOrder(tx, {
      actor,
      input: {
        partnerId: overseas.id,
        orderedOn: today,
        dueOn: addDays(today, 21),
        exchangeRate: "1350.000000",
        shipTo: null,
        partnerOrderRef: null,
        note: MARKER_NOTE,
        lines: [{ id: undefined, itemId: product.id, qty: "5.000", unitPrice: "12.00", dueOn: null, note: null, isCancelled: false }],
      },
      today,
      now,
    });

    await saveLead(tx, {
      actor,
      input: { id: undefined, partnerId: undefined, prospectName: "[샘플] 잠재 거래처 D", region: "domestic", stage: "quote", expectedAmount: "5000000.00", currency: "KRW", note: "[샘플] 견적서 발송", ownerPositionId: owner.id },
      now,
    });
    await saveLead(tx, {
      actor,
      input: { id: undefined, partnerId: overseas.id, prospectName: null, region: "overseas", stage: "negotiation", expectedAmount: "12000.00", currency: "USD", note: "[샘플] 추가 물량 협의", ownerPositionId: owner.id },
      now,
    });
  });
}
