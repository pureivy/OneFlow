import { and, asc, eq, inArray } from "drizzle-orm";
import {
  appUser,
  department,
  item,
  partner,
  position,
  salesLead,
  salesOrder,
  salesOrderChange,
  salesOrderLine,
  type SalesOrderChangeType,
  type SalesOrderStatus,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { functionsGranting, type BaseDepartmentFunction } from "@/lib/authz";
import type { Tx } from "@/lib/db";
import { dec, formatQty, toAmount, toQty } from "@/lib/decimal";
import { nextDocNo } from "@/lib/docno";
import { UserError } from "@/lib/errors";
import { notify } from "@/modules/notification/service";
import { resolveResponsible } from "@/modules/org/position-queries";
import { listOpenWorkOrders } from "@/modules/production/queries";
import { getShippedAndPlanned, NO_SHIPMENT } from "@/modules/shipping/queries";
import type { CancelOrderInput, CreateOrderInput, LeadInput, OrderLineInput, UpdateOrderInput } from "./validators";

/**
 * 발주(받은 주문)·영업 진행의 쓰기 로직.
 *
 * - 초안이 없다. 등록하면 바로 확정이고, 그 뒤의 수정·취소는 사유와 함께 `sales_order_change` 에 1건씩 남는다
 *   (저장 1번 = revision +1 = 이력 1행. 여러 줄을 한 번에 바꿔도 1행에 모아 적는다).
 * - 수정·취소는 `sales_order` 행을 FOR UPDATE 로 잠근 뒤 화면이 연 시점의 revision 과 비교한다
 *   (15초마다 갱신되는 공유 보드라 옛 값으로 덮어쓰지 않게). 출고(M9)의 계획·확정도 같은 행을 먼저 잠가야
 *   감량 하한 검사와 엇갈리지 않는다.
 * - 수량 규칙: 감량 하한 = 기출고 + 미확정 출고 계획량. 줄 취소는 둘 다 0 일 때만. 발주 취소는 걸린 출고가 없을 때만.
 * - 종결은 `recomputeOrderClosure` 하나가 판정한다(이력 행 없이 audit 만).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

/** 변경 이력의 before / after 에 담는 줄 값. 바뀐 값만 넣는다(줄을 가리키는 lineId·lineNo·품목은 항상 넣는다). */
export type ChangeLineSnapshot = {
  lineId: number;
  lineNo: number;
  itemCode: string;
  itemName: string;
  unit: string;
  qty?: string;
  unitPrice?: string;
  dueOn?: string | null;
  note?: string | null;
  isCancelled?: boolean;
};

/** 변경 이력의 before / after. 바뀐 머리 값과 바뀐 줄만 담는다. */
export type ChangeSnapshot = {
  status?: SalesOrderStatus;
  dueOn?: string;
  exchangeRate?: string;
  shipTo?: string | null;
  partnerOrderRef?: string | null;
  note?: string | null;
  lines?: ChangeLineSnapshot[];
};

const STALE_MESSAGE = "다른 사람이 이 발주를 먼저 바꿨습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.";

async function lockOrder(tx: Tx, id: number) {
  const [row] = await tx.select().from(salesOrder).where(eq(salesOrder.id, id)).for("update").limit(1);
  return row ?? null;
}

async function loadItems(tx: Tx, ids: readonly number[]) {
  if (ids.length === 0) return new Map<number, { id: number; code: string; name: string; unit: string; isActive: boolean }>();
  const rows = await tx
    .select({ id: item.id, code: item.code, name: item.name, unit: item.unit, isActive: item.isActive })
    .from(item)
    .where(inArray(item.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r]));
}

/** 수량·단가를 DB 형식(소수 3자리·2자리)으로 맞춘다. 이력의 before / after 에 같은 모양으로 남기려는 것이다. */
function normalizeLines(lines: readonly OrderLineInput[]): OrderLineInput[] {
  return lines.map((l) => ({ ...l, qty: toQty(l.qty), unitPrice: toAmount(l.unitPrice) }));
}

function lineLabel(index: number): string {
  return `${index + 1}번째 줄`;
}

// ───────────────────────── 등록 ─────────────────────────

/** 발주 등록. 통화는 거래처의 통화를 옮겨 적고, 원화면 환율은 항상 1 이다. */
export async function createOrder(
  tx: Tx,
  args: { actor: Actor; input: CreateOrderInput; today: string; now: Date },
): Promise<{ id: number; orderNo: string }> {
  const { actor, input, today, now } = args;
  const [p] = await tx
    .select({ id: partner.id, name: partner.name, currency: partner.currency, isCustomer: partner.isCustomer, isActive: partner.isActive })
    .from(partner)
    .where(eq(partner.id, input.partnerId))
    .limit(1);
  if (!p) throw new UserError("거래처를 찾을 수 없습니다.");
  if (!p.isActive) throw new UserError("사용 중지된 거래처에는 발주를 등록할 수 없습니다.");
  if (!p.isCustomer) throw new UserError("판매 거래처로 등록된 곳만 고를 수 있습니다.");

  const currency = p.currency;
  let exchangeRate = "1";
  if (currency !== "KRW") {
    if (input.exchangeRate === null) throw new UserError(`환율을 입력해 주세요(1 ${currency} = 원화 얼마).`);
    exchangeRate = input.exchangeRate;
  }

  const lines = normalizeLines(input.lines).filter((l) => !l.isCancelled);
  if (lines.length === 0) throw new UserError("품목을 한 줄 이상 넣어 주세요.");
  const items = await loadItems(tx, lines.map((l) => l.itemId));
  lines.forEach((l, index) => {
    const it = items.get(l.itemId);
    if (!it) throw new UserError(`${lineLabel(index)}: 품목을 찾을 수 없습니다.`);
    if (!it.isActive) throw new UserError(`${lineLabel(index)}: 사용 중지된 품목입니다(${it.name}).`);
    if (l.dueOn !== null && l.dueOn < input.orderedOn) throw new UserError(`${lineLabel(index)}: 납기일은 발주일보다 빠를 수 없습니다.`);
  });

  const orderNo = await nextDocNo(tx, "SO", today);
  const [created] = await tx
    .insert(salesOrder)
    .values({
      orderNo,
      partnerId: p.id,
      currency,
      exchangeRate,
      orderedOn: input.orderedOn,
      dueOn: input.dueOn,
      status: "confirmed",
      shipTo: input.shipTo,
      partnerOrderRef: input.partnerOrderRef,
      note: input.note,
      revision: 0,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const createdLines = await tx
    .insert(salesOrderLine)
    .values(
      lines.map((l, index) => ({
        salesOrderId: created.id,
        lineNo: index + 1,
        itemId: l.itemId,
        qty: l.qty,
        unitPrice: l.unitPrice,
        dueOn: l.dueOn,
        note: l.note,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning();
  await writeAudit(tx, { actor, action: "create", entityTable: "sales_order", entityId: created.id, after: { ...created, lines: createdLines } });
  return { id: created.id, orderNo };
}

// ───────────────────────── 변경 ─────────────────────────

type LineRow = typeof salesOrderLine.$inferSelect;

/**
 * 발주 변경(사유 필수). 머리(납기·환율·배송지·거래처 발주번호·메모)와 줄(수량·단가·납기·메모, 줄 추가·줄 취소)을 한 번에 받는다.
 * - 입력에 없는 기존 줄은 그대로 둔다. 품목은 바꿀 수 없다(줄을 취소하고 새 줄을 넣는다).
 * - 바뀐 것이 없으면 거부한다(이력·revision 이 늘지 않는다).
 * - 종결된 발주도 고칠 수 있다(수량을 늘리면 종결이 풀린다). 취소된 발주는 고칠 수 없다.
 */
export async function updateOrder(
  tx: Tx,
  args: { actor: Actor; input: UpdateOrderInput; today: string; now: Date },
): Promise<{ id: number; revision: number; status: SalesOrderStatus }> {
  const { actor, today, now } = args;
  const input = { ...args.input, lines: normalizeLines(args.input.lines) };
  const order = await lockOrder(tx, input.id);
  if (!order) throw new UserError("발주를 찾을 수 없습니다.");
  if (order.status === "cancelled") throw new UserError("취소된 발주는 수정할 수 없습니다.");
  if (order.revision !== input.revision) throw new UserError(STALE_MESSAGE);

  const existing = await tx.select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, order.id)).orderBy(asc(salesOrderLine.lineNo)).for("update");
  const byId = new Map(existing.map((l) => [l.id, l]));
  const items = await loadItems(tx, [...existing.map((l) => l.itemId), ...input.lines.map((l) => l.itemId)]);
  const shipments = await getShippedAndPlanned(existing.map((l) => l.id), tx);

  // ── 머리 ──
  const before: ChangeSnapshot = {};
  const after: ChangeSnapshot = {};
  if (input.dueOn < order.orderedOn) throw new UserError("납기일은 발주일보다 빠를 수 없습니다.");
  if (input.dueOn !== order.dueOn) {
    before.dueOn = order.dueOn;
    after.dueOn = input.dueOn;
  }
  if (order.currency !== "KRW") {
    if (input.exchangeRate === null) throw new UserError(`환율을 입력해 주세요(1 ${order.currency} = 원화 얼마).`);
    if (!dec(input.exchangeRate).eq(order.exchangeRate)) {
      before.exchangeRate = order.exchangeRate;
      after.exchangeRate = input.exchangeRate;
    }
  }
  for (const key of ["shipTo", "partnerOrderRef", "note"] as const) {
    if (input[key] !== order[key]) {
      before[key] = order[key];
      after[key] = input[key];
    }
  }

  // ── 줄 ──
  const snapshotOf = (l: LineRow): ChangeLineSnapshot => {
    const it = items.get(l.itemId);
    return { lineId: l.id, lineNo: l.lineNo, itemCode: it?.code ?? "", itemName: it?.name ?? "", unit: it?.unit ?? "" };
  };
  const updates: { row: LineRow; set: Partial<Pick<LineRow, "qty" | "unitPrice" | "dueOn" | "note" | "isCancelled">> }[] = [];
  const additions: { input: OrderLineInput }[] = [];
  const beforeLines: ChangeLineSnapshot[] = [];
  const afterLines: ChangeLineSnapshot[] = [];
  const touchedItemIds = new Set<number>();
  const seen = new Set<number>();
  let cancelCount = 0;

  input.lines.forEach((l, index) => {
    if (l.dueOn !== null && l.dueOn < order.orderedOn) throw new UserError(`${lineLabel(index)}: 납기일은 발주일보다 빠를 수 없습니다.`);
    if (l.id === undefined) {
      if (l.isCancelled) return; // 넣자마자 취소한 새 줄은 없던 것으로 한다
      const it = items.get(l.itemId);
      if (!it) throw new UserError(`${lineLabel(index)}: 품목을 찾을 수 없습니다.`);
      if (!it.isActive) throw new UserError(`${lineLabel(index)}: 사용 중지된 품목입니다(${it.name}).`);
      additions.push({ input: l });
      touchedItemIds.add(l.itemId);
      return;
    }
    const row = byId.get(l.id);
    if (!row) throw new UserError(`${lineLabel(index)}: 이 발주의 줄이 아닙니다. 화면을 새로 고쳐 주세요.`);
    if (seen.has(row.id)) throw new UserError(`${lineLabel(index)}: 같은 줄이 두 번 들어 있습니다.`);
    seen.add(row.id);
    if (row.isCancelled) return; // 이미 취소된 줄은 되살리거나 고치지 않는다
    if (row.itemId !== l.itemId) throw new UserError(`${lineLabel(index)}: 품목은 바꿀 수 없습니다. 줄을 취소하고 새 줄을 추가해 주세요.`);

    const ship = shipments.get(row.id) ?? NO_SHIPMENT;
    const floor = dec(ship.shipped).plus(ship.openPlanned);
    const name = items.get(row.itemId)?.name ?? "";
    if (l.isCancelled) {
      if (floor.gt(0)) {
        throw new UserError(
          `${name}: 이미 출고됐거나 출고계획이 있는 줄은 취소할 수 없습니다(출고 ${formatQty(ship.shipped)}, 출고계획 ${formatQty(ship.openPlanned)}).`,
        );
      }
      updates.push({ row, set: { isCancelled: true } });
      beforeLines.push({ ...snapshotOf(row), qty: row.qty, isCancelled: false });
      afterLines.push({ ...snapshotOf(row), isCancelled: true });
      touchedItemIds.add(row.itemId);
      cancelCount += 1;
      return;
    }

    const set: (typeof updates)[number]["set"] = {};
    const b = snapshotOf(row);
    const a = snapshotOf(row);
    if (!dec(l.qty).eq(row.qty)) {
      if (dec(l.qty).lt(floor)) {
        throw new UserError(
          `${name}: 수량을 ${formatQty(floor)} 아래로 줄일 수 없습니다(이미 출고 ${formatQty(ship.shipped)} + 출고계획 ${formatQty(ship.openPlanned)}).`,
        );
      }
      set.qty = l.qty;
      b.qty = row.qty;
      a.qty = l.qty;
      touchedItemIds.add(row.itemId);
    }
    if (!dec(l.unitPrice).eq(row.unitPrice)) {
      set.unitPrice = l.unitPrice;
      b.unitPrice = row.unitPrice;
      a.unitPrice = l.unitPrice;
    }
    if (l.dueOn !== row.dueOn) {
      set.dueOn = l.dueOn;
      b.dueOn = row.dueOn;
      a.dueOn = l.dueOn;
      touchedItemIds.add(row.itemId);
    }
    if (l.note !== row.note) {
      set.note = l.note;
      b.note = row.note;
      a.note = l.note;
    }
    if (Object.keys(set).length === 0) return;
    updates.push({ row, set });
    beforeLines.push(b);
    afterLines.push(a);
  });

  const activeBefore = existing.filter((l) => !l.isCancelled).length;
  if (activeBefore - cancelCount + additions.length < 1) {
    throw new UserError("모든 줄을 취소할 수는 없습니다. 발주 전체를 취소하려면 발주 취소를 눌러 주세요.");
  }

  const headChanged = Object.keys(after).length > 0;
  if (!headChanged && updates.length === 0 && additions.length === 0) throw new UserError("바뀐 내용이 없습니다.");

  // ── 쓰기 ──
  const nextRevision = order.revision + 1;
  for (const u of updates) {
    await tx.update(salesOrderLine).set({ ...u.set, updatedAt: now }).where(eq(salesOrderLine.id, u.row.id));
  }
  let lineNo = existing.reduce((max, l) => Math.max(max, l.lineNo), 0);
  const addedIds: number[] = [];
  for (const add of additions) {
    lineNo += 1;
    const [created] = await tx
      .insert(salesOrderLine)
      .values({
        salesOrderId: order.id,
        lineNo,
        itemId: add.input.itemId,
        qty: add.input.qty,
        unitPrice: add.input.unitPrice,
        dueOn: add.input.dueOn,
        note: add.input.note,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    addedIds.push(created.id);
    afterLines.push({ ...snapshotOf(created), qty: created.qty, unitPrice: created.unitPrice, dueOn: created.dueOn, note: created.note });
  }
  if (beforeLines.length > 0) before.lines = beforeLines;
  if (afterLines.length > 0) after.lines = afterLines;

  await tx
    .update(salesOrder)
    .set({
      dueOn: input.dueOn,
      exchangeRate: after.exchangeRate ?? order.exchangeRate,
      shipTo: input.shipTo,
      partnerOrderRef: input.partnerOrderRef,
      note: input.note,
      revision: nextRevision,
      updatedAt: now,
    })
    .where(eq(salesOrder.id, order.id));

  const onlyAdds = !headChanged && updates.length === 0;
  const onlyCancels = !headChanged && additions.length === 0 && updates.length === cancelCount;
  const changeType: SalesOrderChangeType = onlyAdds ? "line_add" : onlyCancels ? "line_cancel" : "update";
  const touchedLineIds = [...updates.map((u) => u.row.id), ...addedIds];
  const hasBefore = Object.keys(before).length > 0;
  await tx.insert(salesOrderChange).values({
    salesOrderId: order.id,
    salesOrderLineId: !headChanged && touchedLineIds.length === 1 ? touchedLineIds[0] : null,
    revision: nextRevision,
    changeType,
    before: hasBefore ? before : null,
    after,
    reason: input.reason,
    changedBy: actor.id,
    changedAt: now,
  });
  await writeAudit(tx, {
    actor,
    action: "update",
    entityTable: "sales_order",
    entityId: order.id,
    before: hasBefore ? before : null,
    after: { ...after, revision: nextRevision },
    reason: input.reason,
  });

  const status = await recomputeOrderClosure(tx, { orderId: order.id, actor, now });

  // 알림: 생산·물류가 알아야 하는 변경(수량·납기·배송지·줄 추가·취소)만. 단가·메모만 바뀐 것은 알리지 않고, 본문에 금액을 넣지 않는다.
  const summary = describeChange(before, after);
  if (summary.length > 0) {
    const itemIds = touchedItemIds.size > 0 ? [...touchedItemIds] : existing.filter((l) => !l.isCancelled).map((l) => l.itemId);
    await notifyOrderChange(tx, { actor, orderId: order.id, orderNo: order.orderNo, partnerId: order.partnerId, itemIds, title: "발주 변경", summary, reason: input.reason, today, now });
  }
  return { id: order.id, revision: nextRevision, status };
}

/** 변경 내용을 금액 없이 한 줄씩 적는다(알림 본문). 단가·환율·메모·거래처 발주번호는 뺀다. */
function describeChange(before: ChangeSnapshot, after: ChangeSnapshot): string[] {
  const out: string[] = [];
  if (after.dueOn !== undefined) out.push(`납기 ${before.dueOn} → ${after.dueOn}`);
  if (after.shipTo !== undefined) out.push(`배송지 ${before.shipTo ?? "없음"} → ${after.shipTo ?? "없음"}`);
  const beforeById = new Map((before.lines ?? []).map((l) => [l.lineId, l]));
  for (const a of after.lines ?? []) {
    const b = beforeById.get(a.lineId);
    if (!b) {
      out.push(`줄 추가: ${a.itemName} ${formatQty(a.qty ?? "0")} ${a.unit}`);
      continue;
    }
    if (a.isCancelled) {
      out.push(`줄 취소: ${a.itemName} ${formatQty(b.qty ?? "0")} ${a.unit}`);
      continue;
    }
    if (a.qty !== undefined) out.push(`${a.itemName} 수량 ${formatQty(b.qty ?? "0")} → ${formatQty(a.qty)} ${a.unit}`);
    if (a.dueOn !== undefined) out.push(`${a.itemName} 납기 ${b.dueOn ?? "발주 납기"} → ${a.dueOn ?? "발주 납기"}`);
  }
  return out;
}

// ───────────────────────── 취소 ─────────────────────────

/**
 * 발주 취소(사유 필수). 취소된 발주는 잔량·필요수량·금액 집계에서 빠진다.
 * - 출고가 확정됐거나 피킹(스캔)을 시작한 출고가 있으면 취소할 수 없다.
 * - 출고계획(planned)만 있는 경우도 막는다(정본의 "피킹 이후 차단"보다 엄격하다). 물류가 출고계획을 먼저 취소한다:
 *   발주 취소가 남의 계획·할당을 말없이 지우지 않게 하고, 발주 service 가 출고 service 를 부르는 순환(출고 → 발주의 종결 판정)을 만들지 않는다.
 */
export async function cancelOrder(
  tx: Tx,
  args: { actor: Actor; input: CancelOrderInput; today: string; now: Date },
): Promise<{ id: number; revision: number }> {
  const { actor, input, today, now } = args;
  const order = await lockOrder(tx, input.id);
  if (!order) throw new UserError("발주를 찾을 수 없습니다.");
  if (order.status === "cancelled") throw new UserError("이미 취소된 발주입니다.");
  if (order.status === "closed") throw new UserError("출고가 끝나 종결된 발주는 취소할 수 없습니다.");
  if (order.revision !== input.revision) throw new UserError(STALE_MESSAGE);

  const lines = await tx.select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, order.id)).for("update");
  const shipments = await getShippedAndPlanned(lines.map((l) => l.id), tx);
  const all = [...shipments.values()];
  if (all.some((s) => s.hasConfirmed || dec(s.shipped).gt(0))) throw new UserError("이미 출고된 수량이 있어 취소할 수 없습니다. 남은 수량만 없애려면 수량을 출고된 만큼으로 줄여 주세요.");
  if (all.some((s) => s.hasPicking)) throw new UserError("피킹을 시작한 출고가 있어 취소할 수 없습니다. 물류 담당에게 출고를 먼저 정리해 달라고 요청해 주세요.");
  if (all.some((s) => s.hasPlanned)) throw new UserError("출고계획이 잡혀 있어 취소할 수 없습니다. 물류 담당에게 출고계획 취소를 요청한 뒤 다시 시도해 주세요(출고 화면에서 그 출고를 취소하면 됩니다).");

  const nextRevision = order.revision + 1;
  await tx.update(salesOrder).set({ status: "cancelled", cancelledAt: now, revision: nextRevision, updatedAt: now }).where(eq(salesOrder.id, order.id));
  const before: ChangeSnapshot = { status: order.status };
  const after: ChangeSnapshot = { status: "cancelled" };
  await tx.insert(salesOrderChange).values({
    salesOrderId: order.id,
    revision: nextRevision,
    changeType: "order_cancel",
    before,
    after,
    reason: input.reason,
    changedBy: actor.id,
    changedAt: now,
  });
  await writeAudit(tx, { actor, action: "status", entityTable: "sales_order", entityId: order.id, before, after: { ...after, revision: nextRevision }, reason: input.reason });

  const itemIds = lines.filter((l) => !l.isCancelled).map((l) => l.itemId);
  await notifyOrderChange(tx, { actor, orderId: order.id, orderNo: order.orderNo, partnerId: order.partnerId, itemIds, title: "발주 취소", summary: ["발주 전체가 취소됐습니다."], reason: input.reason, today, now });
  return { id: order.id, revision: nextRevision };
}

// ───────────────────────── 종결 판정 ─────────────────────────

/**
 * 발주 종결 판정(하나뿐인 판정 함수). 수량 변경·줄 취소 뒤와 출고 확정(M9) 뒤에 부른다.
 * - 살아 있는 줄이 모두 "출고 ≥ 발주 수량"이면 closed, 아니면 confirmed 로 맞춘다(종결됐다가 수량이 늘면 풀린다).
 * - 취소된 발주는 건드리지 않는다. 살아 있는 줄이 없으면 판정하지 않는다.
 * - 사람이 한 변경이 아니므로 sales_order_change 를 쓰지 않고 revision 도 올리지 않는다. 바뀌었을 때만 audit 1건.
 */
export async function recomputeOrderClosure(tx: Tx, args: { orderId: number; actor: Actor | null; now: Date }): Promise<SalesOrderStatus> {
  const order = await lockOrder(tx, args.orderId);
  if (!order) throw new Error(`발주가 없습니다: ${args.orderId}`);
  if (order.status === "cancelled") return order.status;
  const lines = await tx
    .select({ id: salesOrderLine.id, qty: salesOrderLine.qty })
    .from(salesOrderLine)
    .where(and(eq(salesOrderLine.salesOrderId, order.id), eq(salesOrderLine.isCancelled, false)));
  if (lines.length === 0) return order.status;
  const shipments = await getShippedAndPlanned(lines.map((l) => l.id), tx);
  const allShipped = lines.every((l) => dec(shipments.get(l.id)?.shipped ?? "0").gte(l.qty));
  const next: SalesOrderStatus = allShipped ? "closed" : "confirmed";
  if (next === order.status) return next;
  await tx.update(salesOrder).set({ status: next, closedAt: next === "closed" ? args.now : null, updatedAt: args.now }).where(eq(salesOrder.id, order.id));
  await writeAudit(tx, {
    actor: args.actor,
    action: "status",
    entityTable: "sales_order",
    entityId: order.id,
    before: { status: order.status },
    after: { status: next },
    reason: next === "closed" ? "전 줄 출고 완료 — 자동 종결" : "미출고 잔량 발생 — 종결 해제",
  });
  return next;
}

// ───────────────────────── 알림 ─────────────────────────

/** 그 기능(생산·물류)을 가진 사용 중 부서의 부서장 직무. 합친 기능(영업·물류 — 물류를 맡는 영업 부서)의 부서도 든다. */
async function headPositionIds(tx: Tx, fn: BaseDepartmentFunction): Promise<number[]> {
  const rows = await tx
    .select({ id: position.id })
    .from(position)
    .innerJoin(department, eq(department.id, position.departmentId))
    .where(and(inArray(department.function, functionsGranting(fn)), eq(department.isActive, true), eq(position.isHead, true), eq(position.isActive, true)))
    .orderBy(asc(position.id));
  return rows.map((r) => r.id);
}

/**
 * 발주 변경·취소 알림(사건형). 받는 사람:
 *   ① 물류 부서장 직무의 책임자 ② 해당 품목에 완료되지 않은 생산지시가 있으면 생산 부서장 직무의 책임자와 그 지시를 만든 계정.
 * work_order 에는 담당 직무 컬럼이 없어 "지시 담당 직무"를 생산 부서장 직무 + 지시 작성 계정으로 읽었다.
 * 바꾼 본인은 뺀다. 본문에는 금액을 넣지 않는다(받는 사람이 금액 권한이 없는 부서다).
 */
async function notifyOrderChange(
  tx: Tx,
  args: { actor: Actor; orderId: number; orderNo: string; partnerId: number; itemIds: number[]; title: string; summary: string[]; reason: string; today: string; now: Date },
): Promise<number> {
  const positionIds = await headPositionIds(tx, "logistics");
  const userIds = new Set<number>();
  const openWorkOrders = await listOpenWorkOrders([...new Set(args.itemIds)], tx);
  if (openWorkOrders.length > 0) {
    positionIds.push(...(await headPositionIds(tx, "production")));
    for (const wo of openWorkOrders) if (wo.createdBy !== null) userIds.add(wo.createdBy);
  }
  const employeeIds = new Set<number>();
  for (const positionId of positionIds) {
    const responsible = await resolveResponsible(positionId, args.today, tx);
    if (responsible) employeeIds.add(responsible.employeeId);
  }
  if (employeeIds.size > 0) {
    const accounts = await tx.select({ id: appUser.id }).from(appUser).where(inArray(appUser.employeeId, [...employeeIds]));
    for (const a of accounts) userIds.add(a.id);
  }
  userIds.delete(args.actor.id);
  if (userIds.size === 0) return 0;

  const recipients = await tx
    .select({ id: appUser.id })
    .from(appUser)
    .where(and(inArray(appUser.id, [...userIds]), eq(appUser.isActive, true)))
    .orderBy(asc(appUser.id));
  const [p] = await tx.select({ name: partner.name }).from(partner).where(eq(partner.id, args.partnerId)).limit(1);
  const body = [...args.summary, `사유: ${args.reason}`].join("\n");
  for (const r of recipients) {
    await notify(tx, {
      recipientUserId: r.id,
      kind: "order_change",
      title: `${args.title}: ${args.orderNo}${p ? ` (${p.name})` : ""}`,
      body,
      link: `/orders?order=${args.orderId}`,
      now: args.now,
    });
  }
  return recipients.length;
}

// ───────────────────────── 영업 진행 ─────────────────────────

/** 영업 진행 1건 등록·수정(단계 변경 포함). 삭제는 없고, 끝난 건은 단계를 성사·중단으로 둔다. */
export async function saveLead(tx: Tx, args: { actor: Actor; input: LeadInput; now: Date; canAmount?: boolean }): Promise<number> {
  const { actor, input, now } = args;
  // 예상 금액은 금액 권한자만 넣는다. 권한이 없으면 받은 값을 버리고, 수정이면 적혀 있던 금액·통화를 그대로 둔다(읽지 못하는 값을 지우지 않게).
  const canAmount = args.canAmount ?? true;
  if (input.partnerId !== undefined) {
    const [p] = await tx.select({ id: partner.id }).from(partner).where(eq(partner.id, input.partnerId)).limit(1);
    if (!p) throw new UserError("거래처를 찾을 수 없습니다.");
  }
  if (input.ownerPositionId !== undefined) {
    const [pos] = await tx.select({ id: position.id, isActive: position.isActive }).from(position).where(eq(position.id, input.ownerPositionId)).limit(1);
    if (!pos) throw new UserError("담당 직무를 찾을 수 없습니다.");
    if (!pos.isActive) throw new UserError("사용 중지된 직무는 담당으로 고를 수 없습니다.");
  }
  const values = {
    partnerId: input.partnerId ?? null,
    prospectName: input.partnerId === undefined ? input.prospectName : null,
    region: input.region,
    stage: input.stage,
    note: input.note,
    ownerPositionId: input.ownerPositionId ?? null,
    ...(canAmount ? { expectedAmount: input.expectedAmount, currency: input.currency } : {}),
  };
  if (input.id === undefined) {
    const [created] = await tx.insert(salesLead).values({ ...values, createdBy: actor.id, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "sales_lead", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(salesLead).where(eq(salesLead.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("영업 진행 건을 찾을 수 없습니다.");
  const [after] = await tx.update(salesLead).set({ ...values, updatedAt: now }).where(eq(salesLead.id, input.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "sales_lead", entityId: after.id, before, after });
  return after.id;
}
