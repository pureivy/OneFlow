import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  companyProfile,
  item,
  lot,
  partner,
  salesOrder,
  salesOrderLine,
  salesReturn,
  salesReturnLine,
  shipment,
  shipmentLine,
  shipmentPick,
  transactionStatement,
  warehouse,
  type DeliveryMethod,
  type DeliveryStatus,
  type ReturnDisposition,
  type SalesOrderStatus,
  type SalesReturnKind,
  type ShipmentKind,
  type StatementSnapshot,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { isDateString, seoulDate } from "@/lib/clock";
import type { Tx } from "@/lib/db";
import { dec, formatQty, parseDecimal, toQty } from "@/lib/decimal";
import { nextDocNo } from "@/lib/docno";
import { UserError } from "@/lib/errors";
import { getCompanyName } from "@/lib/settings";
import { compareFefo, isLotAvailable, listFefoCandidates, planFefo } from "@/modules/inventory/queries";
import { shipmentReservationsExcluding } from "@/modules/inventory/reservation";
import { createSalesInvoiceCancelForShipment, createSalesInvoiceForReturn, createSalesInvoiceForShipment, hasSalesInvoiceForShipment } from "@/modules/finance/service";
import { balanceKey, lockItems, postMovement, readBalances } from "@/modules/inventory/service";
import { recomputeOrderClosure } from "@/modules/orders/service";
import { WRONG_ITEM_MESSAGE } from "./labels";
import { getShippedAndPlanned } from "./queries";
import { computeStatementAmounts, type StatementLineInput } from "./statement";

/**
 * 출고·물류의 쓰기 로직(M9).
 *
 * 잠금 순서(바꾸지 않는다): 발주(sales_order) → 출고(shipment) → 발주 줄 → 품목(lockItems, id 오름차순) → 그 밖의 행.
 * - 발주 모듈의 updateOrder·cancelOrder·recomputeOrderClosure 가 발주 행을 먼저 잠그므로, 발주에 딸린 출고의
 *   계획·확정·취소도 발주부터 잠근다(출고 행을 먼저 잠그면 발주 변경과 교착한다).
 * - 스캔(pickShipment)은 발주를 건드리지 않아 출고 → 품목만 잠근다.
 * - 재고를 보고 판단하는 문장(할당 후보, 잔고, 다른 출고의 할당)은 항상 품목 잠금 **뒤의 새 문장**이다(C1).
 *
 * 다른 출고에 잡힌 수량은 `inventory/reservation.ts` 의 기본 reader 가 shipment_pick 에서 읽는다
 * (미확정 출고의 Σ greatest(allocated, picked)). postMovement 의 모든 음수 이동이 그 값을 침범하지 못한다(B4).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

const OPEN_STATUSES = ["planned", "picking"] as const;

function positiveQty(value: string, label: string) {
  const qty = parseDecimal(value);
  if (qty === null || qty.lte(0)) throw new UserError(`${label}: 수량은 0 보다 큰 숫자로 입력해 주세요.`);
  if (!qty.round(3, 0).eq(qty)) throw new UserError(`${label}: 수량은 소수 셋째 자리까지 입력할 수 있습니다.`);
  return qty;
}

function requireReason(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (text === "") throw new UserError("사유를 입력해 주세요.");
  return text;
}

async function lockOrderRow(tx: Tx, id: number) {
  const [row] = await tx.select().from(salesOrder).where(eq(salesOrder.id, id)).for("update").limit(1);
  if (!row) throw new UserError("발주를 찾을 수 없습니다.");
  return row;
}

/** 발주(있으면) → 출고 순서로 잠근다. 출고의 발주는 바뀌지 않으므로 잠금 없이 먼저 읽어도 된다. */
async function lockShipment(tx: Tx, shipmentId: number, options: { withOrder: boolean }) {
  const [peek] = await tx.select({ salesOrderId: shipment.salesOrderId }).from(shipment).where(eq(shipment.id, shipmentId)).limit(1);
  if (!peek) throw new UserError("출고를 찾을 수 없습니다.");
  if (options.withOrder && peek.salesOrderId !== null) await lockOrderRow(tx, peek.salesOrderId);
  const [row] = await tx.select().from(shipment).where(eq(shipment.id, shipmentId)).for("update").limit(1);
  if (!row) throw new UserError("출고를 찾을 수 없습니다.");
  return row;
}

async function loadLines(tx: Tx, shipmentId: number) {
  return tx
    .select({ id: shipmentLine.id, salesOrderLineId: shipmentLine.salesOrderLineId, itemId: shipmentLine.itemId, plannedQty: shipmentLine.plannedQty, itemName: item.name, itemCode: item.code, unit: item.unit, spec: item.spec })
    .from(shipmentLine)
    .innerJoin(item, eq(item.id, shipmentLine.itemId))
    .where(eq(shipmentLine.shipmentId, shipmentId))
    .orderBy(asc(shipmentLine.id));
}

async function loadPicks(tx: Tx, lineIds: readonly number[]) {
  if (lineIds.length === 0) return [];
  return tx
    .select({
      id: shipmentPick.id,
      shipmentLineId: shipmentPick.shipmentLineId,
      itemId: shipmentPick.itemId,
      lotId: shipmentPick.lotId,
      warehouseId: shipmentPick.warehouseId,
      allocatedQty: shipmentPick.allocatedQty,
      pickedQty: shipmentPick.pickedQty,
      lotNo: lot.lotNo,
      manufacturedOn: lot.manufacturedOn,
      expiresOn: lot.expiresOn,
      status: lot.status,
    })
    .from(shipmentPick)
    .innerJoin(lot, eq(lot.id, shipmentPick.lotId))
    .where(inArray(shipmentPick.shipmentLineId, [...lineIds]))
    .orderBy(asc(shipmentPick.id));
}

/**
 * 한 줄의 수량을 선입선출로 할당해 shipment_pick 에 적는다. 품목 잠금 아래에서 부른다.
 * 후보의 가용 수량은 "현재고 − 미확정 출고(자기 출고의 앞 줄 포함)에 잡힌 수량"이라 같은 재고를 두 번 잡지 않는다.
 * 돌려주는 값은 채우지 못한 수량.
 */
async function allocateLine(tx: Tx, args: { lineId: number; itemId: number; qty: string; asOf: string; now: Date }): Promise<string> {
  if (dec(args.qty).lte(0)) return toQty(0);
  const candidates = await listFefoCandidates(args.itemId, args.asOf, {}, tx);
  const plan = planFefo(candidates, args.qty);
  for (const p of plan.picks) {
    await tx
      .insert(shipmentPick)
      .values({ shipmentLineId: args.lineId, itemId: args.itemId, lotId: p.lotId, warehouseId: p.warehouseId, allocatedQty: p.qty, createdAt: args.now, updatedAt: args.now })
      .onConflictDoUpdate({
        target: [shipmentPick.shipmentLineId, shipmentPick.lotId, shipmentPick.warehouseId],
        // 이미 스캔한 행이면 스캔한 수량 위에 얹는다(후보의 가용 수량에는 자기 스캔분이 이미 빠져 있다).
        set: { allocatedQty: sql`greatest(${shipmentPick.allocatedQty}, ${shipmentPick.pickedQty}) + ${p.qty}`, updatedAt: args.now },
      });
  }
  return plan.shortage;
}

// ───────────────────────── 출고계획 ─────────────────────────

export type ShipmentLineInput = { salesOrderLineId?: number | null; itemId?: number | null; qty: string };
export type CreateShipmentInput = {
  kind: ShipmentKind;
  salesOrderId?: number | null;
  /** 샘플 출고의 거래처 */
  partnerId?: number | null;
  /** 교환 출고가 딸린 반품 */
  salesReturnId?: number | null;
  plannedOn: string;
  shipTo?: string | null;
  deliveryMethod?: DeliveryMethod | null;
  note?: string | null;
  lines: ShipmentLineInput[];
};

export type CreatedShipment = { id: number; shipmentNo: string; shortages: { itemName: string; unit: string; shortage: string }[] };

/**
 * 출고계획 생성.
 * - 발주 출고: 발주 줄의 잔량 안에서만(과출고 검사: 확정 출고 수량 + 미확정 계획량 + 이번 ≤ 발주 수량 — C3).
 * - 교환 출고: 교환 반품에 딸린다(품목별 교환 출고 수량 ≤ 반품 수량). 샘플 출고: 거래처와 품목만.
 *   둘 다 발주 줄이 없고 명세서 금액이 0 이며 매출이 아니다(C9).
 * - 만들면서 선입선출로 할당한다(출고 예정일 기준 미만료·출고 가능 LOT, 다른 미확정 출고가 잡은 수량 제외).
 *   재고가 모자라면 할당할 수 있는 만큼만 잡고 부족 수량을 돌려준다(생산 완료 전에 계획을 먼저 세울 수 있게).
 *   부족분은 재고가 생긴 뒤 `reallocateShipment` 로 다시 잡거나, 스캔할 때 검사한다.
 */
export async function createShipment(tx: Tx, args: { actor: Actor; input: CreateShipmentInput; today: string; now: Date }): Promise<CreatedShipment> {
  const { actor, input, today, now } = args;
  if (!isDateString(input.plannedOn)) throw new UserError("출고 예정일을 입력해 주세요.");
  if (input.plannedOn < today) throw new UserError("출고 예정일은 오늘 이후여야 합니다.");
  if (input.lines.length === 0) throw new UserError("출고할 품목을 한 줄 이상 넣어 주세요.");

  let partnerId: number;
  let shipTo = input.shipTo?.trim() || null;
  const lines: { salesOrderLineId: number | null; itemId: number; qty: string }[] = [];

  if (input.kind === "normal") {
    if (!input.salesOrderId) throw new UserError("발주를 골라 주세요.");
    const order = await lockOrderRow(tx, input.salesOrderId);
    if (order.status !== "confirmed") throw new UserError(order.status === "cancelled" ? "취소된 발주입니다." : "출고가 끝나 종결된 발주입니다.");
    partnerId = order.partnerId;
    shipTo = shipTo ?? order.shipTo;
    const orderLines = await tx.select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, order.id)).orderBy(asc(salesOrderLine.lineNo)).for("update");
    const progress = await getShippedAndPlanned(orderLines.map((l) => l.id), tx);
    const names = new Map((await tx.select({ id: item.id, name: item.name, unit: item.unit }).from(item).where(inArray(item.id, orderLines.map((l) => l.itemId)))).map((r) => [r.id, r]));
    const seen = new Set<number>();
    for (const l of input.lines) {
      const orderLine = orderLines.find((o) => o.id === l.salesOrderLineId);
      if (!orderLine) throw new UserError("이 발주의 줄이 아닙니다.");
      const label = names.get(orderLine.itemId)?.name ?? `${orderLine.lineNo}번 줄`;
      if (orderLine.isCancelled) throw new UserError(`${label}: 취소된 줄입니다.`);
      if (seen.has(orderLine.id)) throw new UserError(`${label}: 같은 발주 줄이 두 번 들어 있습니다.`);
      seen.add(orderLine.id);
      const qty = positiveQty(l.qty, label);
      const p = progress.get(orderLine.id);
      const room = dec(orderLine.qty).minus(p?.shipped ?? "0").minus(p?.openPlanned ?? "0");
      if (qty.gt(room)) {
        throw new UserError(`${label}: 발주 수량을 넘습니다. 출고 계획을 세울 수 있는 수량은 ${formatQty(room.lt(0) ? 0 : room)} ${names.get(orderLine.itemId)?.unit ?? ""} 입니다.`);
      }
      lines.push({ salesOrderLineId: orderLine.id, itemId: orderLine.itemId, qty: toQty(qty) });
    }
  } else {
    const seen = new Set<number>();
    for (const l of input.lines) {
      if (!l.itemId) throw new UserError("품목을 골라 주세요.");
      if (seen.has(l.itemId)) throw new UserError("같은 품목이 두 번 들어 있습니다.");
      seen.add(l.itemId);
      lines.push({ salesOrderLineId: null, itemId: l.itemId, qty: toQty(positiveQty(l.qty, "출고 수량")) });
    }
    if (input.kind === "exchange") {
      if (!input.salesReturnId) throw new UserError("교환 출고는 반품에서 만듭니다.");
      const [ret] = await tx.select().from(salesReturn).where(eq(salesReturn.id, input.salesReturnId)).for("update").limit(1);
      if (!ret) throw new UserError("반품을 찾을 수 없습니다.");
      if (ret.kind !== "exchange") throw new UserError("교환으로 접수한 반품에서만 교환 출고를 만들 수 있습니다.");
      const [origin] = await tx.select({ partnerId: shipment.partnerId, shipTo: shipment.shipTo }).from(shipment).where(eq(shipment.id, ret.shipmentId)).limit(1);
      partnerId = origin.partnerId;
      shipTo = shipTo ?? origin.shipTo;
      // 품목별: 이미 만든 교환 출고(취소 제외) + 이번 ≤ 반품 수량
      const returned = await tx
        .select({ itemId: shipmentPick.itemId, qty: sql<string>`sum(${salesReturnLine.qty})` })
        .from(salesReturnLine)
        .innerJoin(shipmentPick, eq(shipmentPick.id, salesReturnLine.shipmentPickId))
        .where(eq(salesReturnLine.salesReturnId, ret.id))
        .groupBy(shipmentPick.itemId);
      const already = await tx
        .select({ itemId: shipmentLine.itemId, qty: sql<string>`sum(${shipmentLine.plannedQty})` })
        .from(shipmentLine)
        .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
        .where(and(eq(shipment.salesReturnId, ret.id), ne(shipment.status, "cancelled")))
        .groupBy(shipmentLine.itemId);
      for (const l of lines) {
        const limit = dec(returned.find((r) => r.itemId === l.itemId)?.qty ?? "0");
        const used = dec(already.find((r) => r.itemId === l.itemId)?.qty ?? "0");
        if (used.plus(l.qty).gt(limit)) throw new UserError(`교환 출고 수량이 반품 수량을 넘습니다(반품 ${formatQty(limit)}, 이미 계획한 교환 ${formatQty(used)}).`);
      }
    } else {
      if (!input.partnerId) throw new UserError("거래처를 골라 주세요.");
      const [p] = await tx.select({ id: partner.id, isActive: partner.isActive }).from(partner).where(eq(partner.id, input.partnerId)).limit(1);
      if (!p || !p.isActive) throw new UserError("거래처를 찾을 수 없습니다.");
      partnerId = p.id;
    }
  }

  const items = await lockItems(tx, lines.map((l) => l.itemId));
  const shipmentNo = await nextDocNo(tx, "SH", today);
  const [head] = await tx
    .insert(shipment)
    .values({
      shipmentNo,
      partnerId,
      salesOrderId: input.kind === "normal" ? input.salesOrderId! : null,
      kind: input.kind,
      salesReturnId: input.kind === "exchange" ? input.salesReturnId! : null,
      plannedOn: input.plannedOn,
      shipTo,
      deliveryMethod: input.deliveryMethod ?? null,
      note: input.note?.trim() || null,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const shortages: CreatedShipment["shortages"] = [];
  for (const l of lines) {
    const [line] = await tx.insert(shipmentLine).values({ shipmentId: head.id, salesOrderLineId: l.salesOrderLineId, itemId: l.itemId, plannedQty: l.qty, createdAt: now, updatedAt: now }).returning({ id: shipmentLine.id });
    const shortage = await allocateLine(tx, { lineId: line.id, itemId: l.itemId, qty: l.qty, asOf: input.plannedOn, now });
    if (dec(shortage).gt(0)) shortages.push({ itemName: items.get(l.itemId)!.name, unit: items.get(l.itemId)!.unit, shortage });
  }
  await writeAudit(tx, { actor, action: "create", entityTable: "shipment", entityId: head.id, after: { ...head, lines, shortages } });
  return { id: head.id, shipmentNo, shortages };
}

/**
 * 스캔하지 않은 할당을 풀고 `asOf`(출고 예정일) 기준으로 다시 선입선출 할당한다. 출고 행을 잠근 상태에서 부른다(여기서 품목을 잠근다).
 * 다시 할당(`reallocateShipment`)과 예정일 변경(`saveShipmentInfo`)이 같이 쓴다.
 */
async function reallocateOpenShipment(tx: Tx, args: { shipmentId: number; asOf: string; now: Date }): Promise<CreatedShipment["shortages"]> {
  const lines = await loadLines(tx, args.shipmentId);
  await lockItems(tx, lines.map((l) => l.itemId));
  const lineIds = lines.map((l) => l.id);
  if (lineIds.length === 0) return [];
  await tx.delete(shipmentPick).where(and(inArray(shipmentPick.shipmentLineId, lineIds), eq(shipmentPick.pickedQty, "0")));
  await tx.update(shipmentPick).set({ allocatedQty: sql`${shipmentPick.pickedQty}`, updatedAt: args.now }).where(inArray(shipmentPick.shipmentLineId, lineIds));
  const picks = await loadPicks(tx, lineIds);
  const shortages: CreatedShipment["shortages"] = [];
  for (const l of lines) {
    const picked = picks.filter((p) => p.shipmentLineId === l.id).reduce((s, p) => s.plus(p.pickedQty), dec(0));
    const need = dec(l.plannedQty).minus(picked);
    const shortage = await allocateLine(tx, { lineId: l.id, itemId: l.itemId, qty: toQty(need.lt(0) ? 0 : need), asOf: args.asOf, now: args.now });
    if (dec(shortage).gt(0)) shortages.push({ itemName: l.itemName, unit: l.unit, shortage });
  }
  return shortages;
}

/** 스캔하지 않은 할당을 풀고 지금 재고로 다시 선입선출 할당한다(재고가 뒤늦게 생겼거나 LOT 이 보류된 경우). */
export async function reallocateShipment(tx: Tx, args: { actor: Actor; shipmentId: number; now: Date }): Promise<{ shortages: CreatedShipment["shortages"] }> {
  const head = await lockShipment(tx, args.shipmentId, { withOrder: false });
  if (!(OPEN_STATUSES as readonly string[]).includes(head.status)) throw new UserError("확정되거나 취소된 출고는 다시 할당할 수 없습니다.");
  const shortages = await reallocateOpenShipment(tx, { shipmentId: head.id, asOf: head.plannedOn, now: args.now });
  await writeAudit(tx, { actor: args.actor, action: "update", entityTable: "shipment", entityId: head.id, after: { reallocated: true, shortages } });
  return { shortages };
}

export type ShipmentInfoInput = {
  shipmentId: number;
  plannedOn?: string | null;
  shipTo?: string | null;
  deliveryMethod?: DeliveryMethod | null;
  carrier?: string | null;
  trackingNo?: string | null;
  deliveryStatus?: DeliveryStatus | null;
  note?: string | null;
};

/**
 * 출고 정보·배송 정보 저장. 예정일·배송지는 확정 전에만, 배송 상태는 확정 뒤에만 바꾼다(DB CHECK 와 같은 규칙).
 * 배송 완료로 바꾸면 완료일은 오늘이고, 되돌리면 비운다.
 * 확정 전에 예정일을 바꾸면 스캔하지 않은 할당을 풀고 새 예정일 기준으로 다시 할당하며, 모자란 수량을 돌려준다.
 */
export async function saveShipmentInfo(
  tx: Tx,
  args: { actor: Actor; input: ShipmentInfoInput; today: string; now: Date },
): Promise<{ reallocated: boolean; shortages: CreatedShipment["shortages"] }> {
  const { actor, input, today, now } = args;
  const before = await lockShipment(tx, input.shipmentId, { withOrder: false });
  if (before.status === "cancelled") throw new UserError("취소된 출고입니다.");
  const open = before.status !== "confirmed";
  const set: Partial<typeof shipment.$inferInsert> = {
    deliveryMethod: input.deliveryMethod === undefined ? before.deliveryMethod : input.deliveryMethod,
    carrier: input.carrier === undefined ? before.carrier : input.carrier?.trim() || null,
    trackingNo: input.trackingNo === undefined ? before.trackingNo : input.trackingNo?.trim() || null,
    note: input.note === undefined ? before.note : input.note?.trim() || null,
    updatedAt: now,
  };
  if (open) {
    if (input.plannedOn && input.plannedOn !== before.plannedOn) {
      if (!isDateString(input.plannedOn) || input.plannedOn < today) throw new UserError("출고 예정일은 오늘 이후여야 합니다.");
      set.plannedOn = input.plannedOn;
    }
    if (input.shipTo !== undefined) set.shipTo = input.shipTo?.trim() || null;
    if (input.deliveryStatus && input.deliveryStatus !== "preparing") throw new UserError("배송 상태는 출고를 확정한 뒤에 바꿀 수 있습니다.");
  } else if (input.deliveryStatus && input.deliveryStatus !== before.deliveryStatus) {
    set.deliveryStatus = input.deliveryStatus;
    set.deliveredOn = input.deliveryStatus === "delivered" ? today : null;
  }
  const [after] = await tx.update(shipment).set(set).where(eq(shipment.id, before.id)).returning();
  // 예정일이 바뀌면 할당의 기준일(그날까지 만료되지 않는 LOT)도 바뀐다. 같은 트랜잭션에서 새 예정일로 다시 할당한다
  // (늦춘 날짜에는 기한이 지나는 LOT 을 계속 잡고 있다가 스캔·확정 때에야 거부되지 않게).
  const dateChanged = open && after.plannedOn !== before.plannedOn;
  const shortages = dateChanged ? await reallocateOpenShipment(tx, { shipmentId: before.id, asOf: after.plannedOn, now }) : [];
  await writeAudit(tx, { actor, action: "update", entityTable: "shipment", entityId: before.id, before, after: dateChanged ? { ...after, reallocated: true, shortages } : after });
  return { reallocated: dateChanged, shortages };
}

// ───────────────────────── 스캔(피킹) ─────────────────────────

export type PickInput = {
  shipmentId: number;
  lotId: number;
  /** 비우면 서버가 고른다(이 줄에 할당된 창고 → 재고가 가장 많은 창고) */
  warehouseId?: number | null;
  qty: string;
  /** "더 오래된 LOT 있음" 경고를 보고도 계속하겠다는 선택 */
  acceptOlderLot?: boolean;
  /** 담을 출고 줄(사무 PC 확정이 할당 행의 줄을 그대로 지정한다). 비우면 남은 수량이 있는 첫 줄 */
  shipmentLineId?: number;
};

export type PickResult = { pickId: number; lineId: number; itemName: string; lotNo: string; pickedQty: string; linePicked: string; linePlanned: string; fefoOverridden: boolean };

/**
 * LOT 스캔 + 키패드 수량 1건을 출고에 기록한다(원장은 건드리지 않는다. 차감은 확정 때).
 * 검증(모두 품목 잠금 아래): ① 출고에 없는 품목 → 거부 ② 보류·부적합·기한 지난 LOT → 거부 ③ 줄의 남은 수량 초과 → 거부
 * ④ 선입선출 순서가 더 앞선 LOT 에 아직 스캔하지 않은 자기 할당이 남아 있으면 경고(acceptOlderLot 이어야 계속)
 * ⑤ 자기 할당보다 많이 찍으면(할당하지 않은 LOT 포함) "현재고 − 다른 출고가 잡은 수량" 안에서만 받고,
 *    늘어난 만큼 이 줄의 쓰지 않은 할당을 선입선출 뒤쪽부터 푼다(C5).
 */
export async function pickShipment(tx: Tx, args: { actor: Actor; employeeId: number | null; input: PickInput; today: string; now: Date }): Promise<PickResult> {
  const { actor, input, today, now } = args;
  const head = await lockShipment(tx, input.shipmentId, { withOrder: false });
  if (head.status === "confirmed") throw new UserError("이미 확정된 출고입니다.");
  if (head.status === "cancelled") throw new UserError("취소된 출고입니다.");
  const lines = await loadLines(tx, head.id);
  const [scanned] = await tx.select({ id: lot.id, itemId: lot.itemId }).from(lot).where(eq(lot.id, input.lotId)).limit(1);
  if (!scanned) throw new UserError("LOT 을 찾을 수 없습니다.");
  const sameItem = lines.filter((l) => l.itemId === scanned.itemId);
  if (sameItem.length === 0) throw new UserError(WRONG_ITEM_MESSAGE);
  const qty = positiveQty(input.qty, "스캔 수량");

  await lockItems(tx, lines.map((l) => l.itemId));
  const [lotRow] = await tx.select().from(lot).where(eq(lot.id, input.lotId)).limit(1);
  if (lotRow.status !== "released") throw new UserError(`LOT ${lotRow.lotNo} 은 출고할 수 없는 상태입니다(보류·격리·부적합).`);
  if (!isLotAvailable(lotRow, today)) throw new UserError(`LOT ${lotRow.lotNo} 은 소비기한(${lotRow.expiresOn})이 지났습니다.`);

  const picks = await loadPicks(tx, lines.map((l) => l.id));
  const pickedOf = (lineId: number) => picks.filter((p) => p.shipmentLineId === lineId).reduce((s, p) => s.plus(p.pickedQty), dec(0));
  const targeted = input.shipmentLineId !== undefined ? sameItem.find((l) => l.id === input.shipmentLineId) : undefined;
  if (input.shipmentLineId !== undefined && !targeted) throw new UserError(WRONG_ITEM_MESSAGE);
  const line = targeted ?? sameItem.find((l) => dec(l.plannedQty).gt(pickedOf(l.id))) ?? sameItem[0];
  const room = dec(line.plannedQty).minus(pickedOf(line.id));
  if (qty.gt(room)) throw new UserError(`남은 수량을 넘습니다. ${line.itemName}: 계획 ${formatQty(line.plannedQty)}, 남은 수량 ${formatQty(room.lt(0) ? 0 : room)} ${line.unit}`);

  const linePicks = picks.filter((p) => p.shipmentLineId === line.id);
  const balances = await readBalances(tx, [lotRow.id]);
  let warehouseId = input.warehouseId ?? null;
  if (warehouseId === null) {
    const allocated = linePicks.find((p) => p.lotId === lotRow.id && dec(p.allocatedQty).gt(p.pickedQty)) ?? linePicks.find((p) => p.lotId === lotRow.id);
    if (allocated) warehouseId = allocated.warehouseId;
    else {
      const best = [...balances.entries()].filter(([key]) => key.startsWith(`${lotRow.id}:`)).sort((a, b) => dec(b[1]).cmp(a[1]))[0];
      if (!best || dec(best[1]).lte(0)) throw new UserError(`LOT ${lotRow.lotNo} 은 남은 재고가 없습니다.`);
      warehouseId = Number(best[0].split(":")[1]);
    }
  }

  // ④ 선입선출: 더 앞선 LOT 에 스캔하지 않은 자기 할당이 남았는가
  const older = linePicks.filter((p) => p.lotId !== lotRow.id && dec(p.allocatedQty).gt(p.pickedQty) && compareFefo({ ...p, lotId: p.lotId }, { expiresOn: lotRow.expiresOn, manufacturedOn: lotRow.manufacturedOn, lotId: lotRow.id }) < 0);
  if (older.length > 0 && !input.acceptOlderLot) {
    throw new UserError(`더 오래된 LOT 이 있습니다: ${[...new Set(older.map((p) => p.lotNo))].join(", ")}. 그 LOT 을 먼저 출고하거나 "계속"을 눌러 주세요.`);
  }

  const existing = linePicks.find((p) => p.lotId === lotRow.id && p.warehouseId === warehouseId) ?? null;
  const newPicked = dec(existing?.pickedQty ?? "0").plus(qty);
  const claimed = existing ? (dec(existing.allocatedQty).gt(existing.pickedQty) ? dec(existing.allocatedQty) : dec(existing.pickedQty)) : dec(0);
  if (newPicked.gt(claimed)) {
    // ⑤ 자기 할당을 넘는다: 다른 출고의 할당과 자기 출고의 다른 줄이 잡은 수량을 침범하지 않는지 본다.
    const balance = dec(balances.get(balanceKey(lotRow.id, warehouseId)) ?? "0");
    const others = dec(await shipmentReservationsExcluding(head.id)(tx, { itemId: lotRow.itemId, lotId: lotRow.id, warehouseId, excludeRefs: [] }));
    const ownOtherLines = picks
      .filter((p) => p.shipmentLineId !== line.id && p.lotId === lotRow.id && p.warehouseId === warehouseId)
      .reduce((s, p) => s.plus(dec(p.allocatedQty).gt(p.pickedQty) ? p.allocatedQty : p.pickedQty), dec(0));
    const free = balance.minus(others).minus(ownOtherLines);
    if (newPicked.gt(free)) {
      throw new UserError(
        others.gt(0)
          ? `다른 출고에 잡힌 재고입니다. LOT ${lotRow.lotNo}: 현재고 ${formatQty(balance)}, 다른 출고 할당 ${formatQty(others)}, 이 출고가 쓸 수 있는 수량 ${formatQty(free.lt(0) ? 0 : free)}`
          : `재고가 부족합니다. LOT ${lotRow.lotNo}: 현재고 ${formatQty(balance)}, 이 출고가 쓸 수 있는 수량 ${formatQty(free.lt(0) ? 0 : free)}`,
      );
    }
    // 늘어난 만큼 이 줄의 쓰지 않은 할당을 선입선출 뒤쪽부터 푼다.
    let release = newPicked.minus(claimed);
    const unused = linePicks
      .filter((p) => p.id !== existing?.id && dec(p.allocatedQty).gt(p.pickedQty))
      .sort((a, b) => compareFefo(b, a) || b.warehouseId - a.warehouseId);
    for (const p of unused) {
      if (release.lte(0)) break;
      const spare = dec(p.allocatedQty).minus(p.pickedQty);
      const take = spare.lt(release) ? spare : release;
      await tx.update(shipmentPick).set({ allocatedQty: toQty(dec(p.allocatedQty).minus(take)), updatedAt: now }).where(eq(shipmentPick.id, p.id));
      release = release.minus(take);
    }
  }

  let pickId: number;
  if (existing) {
    pickId = existing.id;
    await tx.update(shipmentPick).set({ pickedQty: toQty(newPicked), scannedAt: now, scannedByEmployeeId: args.employeeId, updatedAt: now }).where(eq(shipmentPick.id, existing.id));
  } else {
    const [created] = await tx
      .insert(shipmentPick)
      .values({ shipmentLineId: line.id, itemId: line.itemId, lotId: lotRow.id, warehouseId, allocatedQty: toQty(0), pickedQty: toQty(newPicked), scannedAt: now, scannedByEmployeeId: args.employeeId, createdAt: now, updatedAt: now })
      .returning({ id: shipmentPick.id });
    pickId = created.id;
  }
  if (head.status === "planned") await tx.update(shipment).set({ status: "picking", updatedAt: now }).where(eq(shipment.id, head.id));
  const fefoOverridden = older.length > 0;
  await writeAudit(tx, {
    actor,
    action: fefoOverridden ? "override" : "update",
    entityTable: "shipment_pick",
    entityId: pickId,
    before: existing ? { pickedQty: existing.pickedQty } : null,
    after: { shipmentId: head.id, lotId: lotRow.id, warehouseId, pickedQty: toQty(newPicked), scanned: toQty(qty), ...(fefoOverridden ? { kind: "fefo_override", olderLots: older.map((p) => p.lotNo) } : {}) },
    reason: fefoOverridden ? "더 오래된 LOT 이 남아 있는데 계속 진행" : null,
  });
  return {
    pickId,
    lineId: line.id,
    itemName: line.itemName,
    lotNo: lotRow.lotNo,
    pickedQty: toQty(newPicked),
    linePicked: toQty(pickedOf(line.id).plus(qty)),
    linePlanned: line.plannedQty,
    fefoOverridden,
  };
}

/** 잘못 찍은 스캔을 지운다(그 LOT 의 스캔 수량을 0 으로). 할당은 그대로 둔다. */
export async function resetPick(tx: Tx, args: { actor: Actor; shipmentId: number; pickId: number; now: Date }): Promise<void> {
  const head = await lockShipment(tx, args.shipmentId, { withOrder: false });
  if (!(OPEN_STATUSES as readonly string[]).includes(head.status)) throw new UserError("확정되거나 취소된 출고는 고칠 수 없습니다.");
  const lines = await loadLines(tx, head.id);
  await lockItems(tx, lines.map((l) => l.itemId));
  const pick = (await loadPicks(tx, lines.map((l) => l.id))).find((p) => p.id === args.pickId);
  if (!pick) throw new UserError("스캔 기록을 찾을 수 없습니다.");
  if (dec(pick.pickedQty).eq(0)) return;
  if (dec(pick.allocatedQty).eq(0)) await tx.delete(shipmentPick).where(eq(shipmentPick.id, pick.id));
  else await tx.update(shipmentPick).set({ pickedQty: toQty(0), scannedAt: null, scannedByEmployeeId: null, updatedAt: args.now }).where(eq(shipmentPick.id, pick.id));
  await writeAudit(tx, { actor: args.actor, action: "update", entityTable: "shipment_pick", entityId: pick.id, before: { pickedQty: pick.pickedQty }, after: { pickedQty: toQty(0) }, reason: "스캔 취소" });
}

// ───────────────────────── 출고 확정 ─────────────────────────

export type ConfirmResult = {
  shipmentId: number;
  shipmentNo: string;
  statementNo: string;
  isPartial: boolean;
  /** 발주 출고면 확정 뒤의 발주 상태 */
  orderStatus: SalesOrderStatus | null;
  /** true 면 이미 확정된 출고라 아무것도 다시 하지 않고 기존 결과를 돌려준 것이다 */
  replayed: boolean;
};

type ConfirmLine = Awaited<ReturnType<typeof loadLines>>[number] & { picked: string };

/** 확정 1단계: 스캔 실적만큼 원장에서 뺀다(shipment_issue, ref = shipment_pick.id). 한 번의 postMovement 로 모든 줄을 쓴다(C2). */
async function issueShipmentStock(tx: Tx, args: { actor: Actor; picks: Awaited<ReturnType<typeof loadPicks>>; now: Date }): Promise<void> {
  await postMovement(tx, {
    actor: args.actor,
    movedAt: args.now,
    lines: args.picks.map((p) => ({ itemId: p.itemId, lotId: p.lotId, warehouseId: p.warehouseId, qty: dec(p.pickedQty).times(-1).toString(), moveType: "shipment_issue" as const, ref: { table: "shipment_pick", id: p.id } })),
  });
}

/**
 * 확정 2단계: 거래명세서 스냅샷(출고당 1건). 단가는 발주 줄의 단가, 교환·샘플은 0.
 * 공급가·부가세 계산은 `computeStatementAmounts`(해외 거래처는 영세율).
 */
async function issueStatement(
  tx: Tx,
  args: { actor: Actor; head: typeof shipment.$inferSelect; lines: ConfirmLine[]; issuedOn: string; today: string; now: Date },
): Promise<{ statementNo: string; snapshot: StatementSnapshot }> {
  const { head, lines } = args;
  const [customer] = await tx.select().from(partner).where(eq(partner.id, head.partnerId)).limit(1);
  const [profile] = await tx.select().from(companyProfile).where(eq(companyProfile.id, 1)).limit(1);
  let currency = customer.currency;
  let orderNo: string | null = null;
  const prices = new Map<number, string>();
  if (head.salesOrderId !== null) {
    const [order] = await tx.select({ orderNo: salesOrder.orderNo, currency: salesOrder.currency }).from(salesOrder).where(eq(salesOrder.id, head.salesOrderId)).limit(1);
    currency = order.currency;
    orderNo = order.orderNo;
    const orderLineIds = lines.map((l) => l.salesOrderLineId).filter((id): id is number => id !== null);
    if (orderLineIds.length > 0) {
      for (const r of await tx.select({ id: salesOrderLine.id, unitPrice: salesOrderLine.unitPrice }).from(salesOrderLine).where(inArray(salesOrderLine.id, orderLineIds))) prices.set(r.id, r.unitPrice);
    }
  }
  const inputs: StatementLineInput[] = lines
    .filter((l) => dec(l.picked).gt(0))
    .map((l) => ({ itemCode: l.itemCode, itemName: l.itemName, spec: l.spec, unit: l.unit, qty: l.picked, unitPrice: l.salesOrderLineId !== null ? (prices.get(l.salesOrderLineId) ?? "0") : "0" }));
  const snapshot: StatementSnapshot = {
    supplier: { name: await getCompanyName(tx), bizRegNo: profile?.bizRegNo ?? null, ceoName: profile?.ceoName ?? null, address: profile?.address ?? null, phone: profile?.phone ?? null },
    customer: { partnerId: customer.id, name: customer.name, bizRegNo: customer.bizRegNo, ceoName: customer.ceoName, address: customer.address },
    issuedOn: args.issuedOn,
    shipmentNo: head.shipmentNo,
    orderNo,
    currency,
    ...computeStatementAmounts(inputs, { currency, taxFree: customer.region === "overseas" }),
  };
  const statementNo = await nextDocNo(tx, "TS", args.today);
  await tx.insert(transactionStatement).values({ shipmentId: head.id, statementNo, snapshot, issuedAt: args.now, issuedBy: args.actor.id });
  return { statementNo, snapshot };
}

/**
 * 출고 확정(한 트랜잭션).
 *  1. 발주 → 출고 순서로 잠그고 상태를 본다. 이미 확정이면 기존 결과를 돌려준다(재전송 — B3). 원장의 원천 문서 유니크가 2차 방어다.
 *  2. 발주 줄을 잠그고 다시 검증한다: 취소되지 않은 줄, 다른 확정 출고 + 이번 스캔 ≤ 발주 수량(C4).
 *  3. 품목 잠금 → 스캔 실적 확인(LOT 상태·기한 재확인). 계획보다 덜 찍었으면 `partial` 을 명시해야 한다.
 *  4. 쓰지 않은 할당을 풀고(스캔 없는 행은 지운다) 상태를 confirmed 로 → `issueShipmentStock` → `issueStatement`
 *     → 매출 생성(M10. `finance/service.ts` 의 `createSalesInvoiceForShipment`: 발주 출고만, 명세서 스냅샷의 금액 그대로,
 *     매출원가 = 스캔 수량 × LOT 단가) → `recomputeOrderClosure`.
 */
export async function confirmShipment(
  tx: Tx,
  args: { actor: Actor; employeeId: number | null; shipmentId: number; partial: boolean; today: string; now: Date },
): Promise<ConfirmResult> {
  const { actor, today, now } = args;
  const head = await lockShipment(tx, args.shipmentId, { withOrder: true });
  if (head.status === "confirmed") {
    const [st] = await tx.select({ statementNo: transactionStatement.statementNo }).from(transactionStatement).where(eq(transactionStatement.shipmentId, head.id)).limit(1);
    let orderStatus: SalesOrderStatus | null = null;
    if (head.salesOrderId !== null) [{ status: orderStatus }] = await tx.select({ status: salesOrder.status }).from(salesOrder).where(eq(salesOrder.id, head.salesOrderId)).limit(1);
    return { shipmentId: head.id, shipmentNo: head.shipmentNo, statementNo: st.statementNo, isPartial: head.isPartial, orderStatus, replayed: true };
  }
  if (head.status === "cancelled") throw new UserError("취소된 출고입니다.");

  const lines = await loadLines(tx, head.id);
  const orderLineIds = lines.map((l) => l.salesOrderLineId).filter((id): id is number => id !== null);
  const orderLines = orderLineIds.length > 0 ? await tx.select().from(salesOrderLine).where(inArray(salesOrderLine.id, orderLineIds)).orderBy(asc(salesOrderLine.id)).for("update") : [];
  if (head.salesOrderId !== null) {
    const [order] = await tx.select({ status: salesOrder.status }).from(salesOrder).where(eq(salesOrder.id, head.salesOrderId)).limit(1);
    if (order.status === "cancelled") throw new UserError("취소된 발주의 출고입니다. 출고계획을 취소해 주세요.");
  }

  await lockItems(tx, lines.map((l) => l.itemId));
  const picks = await loadPicks(tx, lines.map((l) => l.id));
  const done = picks.filter((p) => dec(p.pickedQty).gt(0));
  if (done.length === 0) throw new UserError("스캔한 수량이 없습니다. LOT 라벨을 찍어 수량을 넣은 뒤 확정해 주세요.");
  for (const p of done) {
    if (!isLotAvailable(p, today)) throw new UserError(`LOT ${p.lotNo} 은 지금 출고할 수 없습니다(보류 또는 소비기한 경과). 그 스캔을 지우고 다른 LOT 을 찍어 주세요.`);
  }
  const confirmLines: ConfirmLine[] = lines.map((l) => ({ ...l, picked: toQty(done.filter((p) => p.shipmentLineId === l.id).reduce((s, p) => s.plus(p.pickedQty), dec(0))) }));
  const over = confirmLines.find((l) => dec(l.picked).gt(l.plannedQty));
  if (over) throw new UserError(`${over.itemName}: 스캔한 수량이 계획 수량을 넘습니다.`);
  const isPartial = confirmLines.some((l) => dec(l.picked).lt(l.plannedQty));
  if (isPartial && !args.partial) {
    const short = confirmLines.find((l) => dec(l.picked).lt(l.plannedQty))!;
    throw new UserError(`아직 다 찍지 않았습니다(${short.itemName}: ${formatQty(short.picked)} / ${formatQty(short.plannedQty)} ${short.unit}). 이대로 내보내려면 "부분출고"를 선택해 주세요.`);
  }
  if (orderLines.length > 0) {
    const progress = await getShippedAndPlanned(orderLines.map((l) => l.id), tx);
    for (const l of confirmLines) {
      if (l.salesOrderLineId === null || dec(l.picked).eq(0)) continue;
      const orderLine = orderLines.find((o) => o.id === l.salesOrderLineId)!;
      if (orderLine.isCancelled) throw new UserError(`${l.itemName}: 발주에서 취소된 줄입니다. 출고계획을 취소해 주세요.`);
      const shipped = dec(progress.get(orderLine.id)?.shipped ?? "0");
      if (shipped.plus(l.picked).gt(orderLine.qty)) {
        throw new UserError(`${l.itemName}: 발주 수량을 넘습니다(발주 ${formatQty(orderLine.qty)}, 이미 출고 ${formatQty(shipped)}, 이번 ${formatQty(l.picked)}).`);
      }
    }
  }

  // 쓰지 않은 할당을 푼다. 스캔 없는 행은 지운다(원장·반품이 가리키는 것은 스캔 실적이 있는 행뿐이다).
  const idle = picks.filter((p) => dec(p.pickedQty).eq(0)).map((p) => p.id);
  if (idle.length > 0) await tx.delete(shipmentPick).where(inArray(shipmentPick.id, idle));
  await tx.update(shipmentPick).set({ allocatedQty: sql`${shipmentPick.pickedQty}`, updatedAt: now }).where(inArray(shipmentPick.id, done.map((p) => p.id)));
  const [after] = await tx
    .update(shipment)
    .set({ status: "confirmed", confirmedAt: now, confirmedBy: actor.id, confirmedByEmployeeId: args.employeeId, isPartial, updatedAt: now })
    .where(eq(shipment.id, head.id))
    .returning();

  await issueShipmentStock(tx, { actor, picks: done, now });
  const { statementNo, snapshot } = await issueStatement(tx, { actor, head: after, lines: confirmLines, issuedOn: seoulDate(now), today, now });
  const invoice = await createSalesInvoiceForShipment(tx, {
    actor,
    shipment: after,
    snapshot,
    lines: confirmLines,
    picks: done.map((p) => ({ shipmentLineId: p.shipmentLineId, lotId: p.lotId, pickedQty: p.pickedQty })),
    recognizedOn: seoulDate(now),
    today,
    now,
  });
  await writeAudit(tx, {
    actor,
    action: "status",
    entityTable: "shipment",
    entityId: head.id,
    before: { status: head.status },
    after: { status: "confirmed", isPartial, statementNo, invoiceNo: invoice?.invoiceNo ?? null, totalAmount: snapshot.totalAmount, picks: done.map((p) => ({ pickId: p.id, lotId: p.lotId, warehouseId: p.warehouseId, qty: p.pickedQty })) },
    reason: isPartial ? "부분출고" : null,
  });
  const orderStatus = head.salesOrderId !== null ? await recomputeOrderClosure(tx, { orderId: head.salesOrderId, actor, now }) : null;
  return { shipmentId: head.id, shipmentNo: head.shipmentNo, statementNo, isPartial, orderStatus, replayed: false };
}

// ───────────────────────── 취소 ─────────────────────────

/**
 * 출고 취소(사유 필수).
 * - 미확정(계획·피킹 중): 상태만 바꾼다. 할당은 미확정 출고의 것만 세므로 그 자리에서 풀린다.
 * - 확정: 반품·교환이 접수된 출고는 취소할 수 없다(반품으로 처리한다 — C8).
 *   **매출이 생성된 확정 출고(= 확정된 발주 출고 전부)도 취소할 수 없다**(M10 정본: 매출은 고치거나 무효로 하지 않는다. 반품으로 처리하면
 *   재입고와 음수 매출이 함께 생긴다). 그래서 확정 뒤에 취소할 수 있는 것은 매출이 없는 교환·샘플 출고뿐이다.
 *   나간 수량을 원 LOT·원 창고로 되돌린다. 원장에는 ref 를 붙일 수 있는 역분개 유형이 없어 조정(adjust +, 사유에 출고번호)으로 쓴다.
 *   거래명세서 행은 지우지 않는다(번호를 다시 쓰지 않는다). 취소된 출고의 명세서 PDF 는 열리지 않는다.
 */
export const CONFIRMED_SALE_CANCEL_MESSAGE = "매출이 생성된 확정 출고입니다. 관리 부서(재무)가 \"매출 취소\"로 되돌리거나, 물건이 돌아왔으면 반품으로 처리해 주세요.";

export async function cancelShipment(
  tx: Tx,
  args: {
    actor: Actor;
    shipmentId: number;
    reason: string;
    now: Date;
    /** 매출이 있는 확정 출고도 취소한다(매출 취소, 2026-12-04 — finance.edit 의 액션만 true). 매출은 음수 cancel 행으로 되돌린다 */
    cancelSale?: boolean;
  },
): Promise<{ cancelInvoiceNo: string | null }> {
  const { actor, now } = args;
  const reason = requireReason(args.reason);
  const head = await lockShipment(tx, args.shipmentId, { withOrder: true });
  if (head.status === "cancelled") throw new UserError("이미 취소된 출고입니다.");
  if (head.status === "confirmed") {
    const returns = await tx.select({ id: salesReturn.id }).from(salesReturn).where(eq(salesReturn.shipmentId, head.id)).limit(1);
    if (returns.length > 0) throw new UserError("반품·교환이 접수된 출고는 취소할 수 없습니다. 반품으로 처리해 주세요.");
    if (!args.cancelSale && (await hasSalesInvoiceForShipment(tx, head.id))) throw new UserError(CONFIRMED_SALE_CANCEL_MESSAGE);
    const lines = await loadLines(tx, head.id);
    await lockItems(tx, lines.map((l) => l.itemId));
    const picks = (await loadPicks(tx, lines.map((l) => l.id))).filter((p) => dec(p.pickedQty).gt(0));
    await postMovement(tx, {
      actor,
      movedAt: now,
      lines: picks.map((p) => ({ itemId: p.itemId, lotId: p.lotId, warehouseId: p.warehouseId, qty: p.pickedQty, moveType: "adjust" as const, reason: `출고 취소 ${head.shipmentNo}: ${reason}` })),
    });
  }
  await tx
    .update(shipment)
    .set({ status: "cancelled", cancelledAt: now, confirmedAt: null, isPartial: false, deliveryStatus: "preparing", deliveredOn: null, updatedAt: now })
    .where(eq(shipment.id, head.id));
  await writeAudit(tx, { actor, action: "status", entityTable: "shipment", entityId: head.id, before: { status: head.status, confirmedAt: head.confirmedAt, isPartial: head.isPartial }, after: { status: "cancelled" }, reason });
  let cancelInvoiceNo: string | null = null;
  if (head.status === "confirmed" && args.cancelSale) {
    const cancelled = await createSalesInvoiceCancelForShipment(tx, { actor, shipmentId: head.id, shipmentNo: head.shipmentNo, reason, recognizedOn: seoulDate(now), today: seoulDate(now), now });
    cancelInvoiceNo = cancelled?.invoiceNo ?? null;
  }
  if (head.status === "confirmed" && head.salesOrderId !== null) await recomputeOrderClosure(tx, { orderId: head.salesOrderId, actor, now });
  return { cancelInvoiceNo };
}

/**
 * 사무 PC 출고 확정(2026-12-04, 사유 필수). 패드에서 LOT 을 찍지 않고 **저장된 할당(선입선출)대로** 담은 뒤 패드와 같은 `confirmShipment`로 확정한다
 * (재고 차감·거래명세서·매출·발주 종결이 한 트랜잭션). 매출 취소 뒤 다시 확정하는 경우처럼 물건이 이미 나갔거나 스캐너를 쓸 수 없을 때를 위한 길이다.
 * 할당이 계획보다 적으면 partial(부분출고)을 명시해야 한다. 담는 검사(LOT 상태·소비기한·남은 수량)는 pickShipment 그대로 거친다.
 * 확정한 출고에는 사유를 `office_confirm_reason`으로 남기고, 감사 기록에도 남긴다.
 */
export async function officeConfirmShipment(
  tx: Tx,
  args: { actor: Actor; shipmentId: number; reason: string; partial: boolean; today: string; now: Date },
): Promise<ConfirmResult> {
  const { actor, today, now } = args;
  const reason = requireReason(args.reason);
  // 잠금 순서는 다른 경로와 같게 발주 → 출고 → 품목(pickShipment·confirmShipment 의 다시 잠금은 이미 잡은 행이라 기다리지 않는다)
  const head = await lockShipment(tx, args.shipmentId, { withOrder: true });
  if (head.status === "confirmed") throw new UserError("이미 확정된 출고입니다.");
  if (head.status === "cancelled") throw new UserError("취소된 출고입니다.");
  const lines = await loadLines(tx, head.id);
  const lineIds = lines.map((l) => l.id);
  // 할당 행마다 그 줄로 담는다. 담기가 다른 행의 할당을 바꿀 수 있어 매번 다시 읽는다.
  for (const pickId of (await loadPicks(tx, lineIds)).map((p) => p.id)) {
    const p = (await loadPicks(tx, lineIds)).find((row) => row.id === pickId);
    if (!p) continue;
    const rest = dec(p.allocatedQty).minus(p.pickedQty);
    if (rest.lte(0)) continue;
    await pickShipment(tx, { actor, employeeId: null, input: { shipmentId: head.id, shipmentLineId: p.shipmentLineId, lotId: p.lotId, warehouseId: p.warehouseId, qty: toQty(rest), acceptOlderLot: true }, today, now });
  }
  const picks = await loadPicks(tx, lineIds);
  if (!picks.some((p) => dec(p.allocatedQty).gt(0) || dec(p.pickedQty).gt(0))) throw new UserError("할당된 재고가 없습니다. \"다시 할당\"으로 재고를 잡은 뒤 확정해 주세요.");
  const result = await confirmShipment(tx, { actor, employeeId: null, shipmentId: head.id, partial: args.partial, today, now });
  await tx.update(shipment).set({ officeConfirmReason: reason }).where(eq(shipment.id, head.id));
  await writeAudit(tx, { actor, action: "override", entityTable: "shipment", entityId: head.id, after: { officeConfirm: true, statementNo: result.statementNo, isPartial: result.isPartial }, reason });
  return result;
}

// ───────────────────────── 반품·교환 ─────────────────────────

export type ReturnInput = { shipmentId: number; kind: SalesReturnKind; reason: string; note?: string | null; lines: { shipmentPickId: number; qty: string }[] };

/**
 * 반품·교환 접수. 줄은 원 출고의 스캔 실적(shipment_pick = LOT·창고)을 가리킨다.
 * 한도(품목 잠금 아래): 그 pick 의 기존 반품 수량 + 이번 ≤ 스캔(출고) 수량 — C7.
 */
export async function createReturn(tx: Tx, args: { actor: Actor; input: ReturnInput; today: string; now: Date }): Promise<{ id: number; returnNo: string }> {
  const { actor, input, today, now } = args;
  const reason = requireReason(input.reason);
  if (input.lines.length === 0) throw new UserError("반품할 LOT 을 한 줄 이상 넣어 주세요.");
  const head = await lockShipment(tx, input.shipmentId, { withOrder: false });
  if (head.status !== "confirmed") throw new UserError("확정된 출고만 반품을 접수할 수 있습니다.");
  const lines = await loadLines(tx, head.id);
  await lockItems(tx, lines.map((l) => l.itemId));
  const picks = await loadPicks(tx, lines.map((l) => l.id));
  const pickIds = input.lines.map((l) => l.shipmentPickId);
  if (new Set(pickIds).size !== pickIds.length) throw new UserError("같은 LOT 이 두 번 들어 있습니다.");
  const prior = await tx
    .select({ pickId: salesReturnLine.shipmentPickId, qty: sql<string>`sum(${salesReturnLine.qty})` })
    .from(salesReturnLine)
    .where(inArray(salesReturnLine.shipmentPickId, pickIds))
    .groupBy(salesReturnLine.shipmentPickId);
  const rows = input.lines.map((l) => {
    const pick = picks.find((p) => p.id === l.shipmentPickId);
    if (!pick) throw new UserError("이 출고에서 나간 LOT 이 아닙니다.");
    const qty = positiveQty(l.qty, `LOT ${pick.lotNo}`);
    const returned = dec(prior.find((r) => r.pickId === pick.id)?.qty ?? "0");
    const limit = dec(pick.pickedQty).minus(returned);
    if (qty.gt(limit)) throw new UserError(`LOT ${pick.lotNo}: 반품할 수 있는 수량은 ${formatQty(limit.lt(0) ? 0 : limit)} 입니다(출고 ${formatQty(pick.pickedQty)}, 이미 반품 ${formatQty(returned)}).`);
    return { shipmentPickId: pick.id, qty: toQty(qty) };
  });
  const returnNo = await nextDocNo(tx, "RT", today);
  const [created] = await tx.insert(salesReturn).values({ returnNo, shipmentId: head.id, kind: input.kind, reason, note: input.note?.trim() || null, createdBy: actor.id, createdAt: now, updatedAt: now }).returning();
  await tx.insert(salesReturnLine).values(rows.map((r) => ({ ...r, salesReturnId: created.id, createdAt: now, updatedAt: now })));
  await writeAudit(tx, { actor, action: "create", entityTable: "sales_return", entityId: created.id, after: { ...created, lines: rows }, reason });
  return { id: created.id, returnNo };
}

/** 반품 입고 확인(물건 도착). 접수 → 입고. */
export async function receiveReturn(tx: Tx, args: { actor: Actor; returnId: number; now: Date }): Promise<void> {
  const [before] = await tx.select().from(salesReturn).where(eq(salesReturn.id, args.returnId)).for("update").limit(1);
  if (!before) throw new UserError("반품을 찾을 수 없습니다.");
  if (before.status !== "requested") throw new UserError("이미 입고 확인한 반품입니다.");
  await tx.update(salesReturn).set({ status: "received", receivedAt: args.now, updatedAt: args.now }).where(eq(salesReturn.id, before.id));
  await writeAudit(tx, { actor: args.actor, action: "status", entityTable: "sales_return", entityId: before.id, before: { status: before.status }, after: { status: "received" } });
}

export type InspectInput = { returnId: number; lines: { lineId: number; disposition: ReturnDisposition; warehouseId?: number | null }[] };

/**
 * 반품 검수(입고 → 검수 완료). 줄마다 처분을 정한다.
 * - 재입고: 원 LOT 으로 되돌린다(원장 sales_return +, ref = 이 반품 줄). - 폐기: 재고로 들이지 않는다(원장 기록 없음).
 * - 일반 반품이면 같은 트랜잭션에서 반품 매출(음수)을 만든다(M10). 교환으로 접수한 반품은 매출을 되돌리지 않는다.
 */
export async function inspectReturn(tx: Tx, args: { actor: Actor; input: InspectInput; now: Date }): Promise<{ restocked: number; scrapped: number }> {
  const { actor, input, now } = args;
  const [before] = await tx.select().from(salesReturn).where(eq(salesReturn.id, input.returnId)).for("update").limit(1);
  if (!before) throw new UserError("반품을 찾을 수 없습니다.");
  if (before.status === "requested") throw new UserError("입고 확인을 먼저 해 주세요.");
  if (before.status === "inspected") throw new UserError("이미 검수를 마친 반품입니다.");
  const rows = await tx
    .select({ id: salesReturnLine.id, qty: salesReturnLine.qty, itemId: shipmentPick.itemId, lotId: shipmentPick.lotId, shipmentLineId: shipmentPick.shipmentLineId, lotNo: lot.lotNo })
    .from(salesReturnLine)
    .innerJoin(shipmentPick, eq(shipmentPick.id, salesReturnLine.shipmentPickId))
    .innerJoin(lot, eq(lot.id, shipmentPick.lotId))
    .where(eq(salesReturnLine.salesReturnId, before.id))
    .orderBy(asc(salesReturnLine.id));
  await lockItems(tx, rows.map((r) => r.itemId));
  const decided = rows.map((r) => {
    const d = input.lines.find((l) => l.lineId === r.id);
    if (!d) throw new UserError(`LOT ${r.lotNo}: 재입고·폐기 중 하나를 골라 주세요.`);
    if (d.disposition === "restock" && !d.warehouseId) throw new UserError(`LOT ${r.lotNo}: 재입고할 창고를 골라 주세요.`);
    return { ...r, disposition: d.disposition, warehouseId: d.disposition === "restock" ? d.warehouseId! : null };
  });
  const restock = decided.filter((d) => d.disposition === "restock");
  if (restock.length > 0) {
    const whs = await tx.select({ id: warehouse.id, isActive: warehouse.isActive }).from(warehouse).where(inArray(warehouse.id, restock.map((d) => d.warehouseId!)));
    if (restock.some((d) => !whs.find((w) => w.id === d.warehouseId)?.isActive)) throw new UserError("재입고할 창고를 찾을 수 없습니다.");
  }
  for (const d of decided) {
    await tx.update(salesReturnLine).set({ disposition: d.disposition, warehouseId: d.warehouseId, updatedAt: now }).where(eq(salesReturnLine.id, d.id));
  }
  if (restock.length > 0) {
    await postMovement(tx, {
      actor,
      movedAt: now,
      lines: restock.map((d) => ({ itemId: d.itemId, lotId: d.lotId, warehouseId: d.warehouseId!, qty: d.qty, moveType: "sales_return" as const, ref: { table: "sales_return_line", id: d.id } })),
    });
  }
  await tx.update(salesReturn).set({ status: "inspected", inspectedAt: now, updatedAt: now }).where(eq(salesReturn.id, before.id));
  // 반품 매출(M10): 일반 반품이고 원 출고에 매출이 있으면 음수 매출 1건. 인식일 = 검수완료일.
  const invoice = await createSalesInvoiceForReturn(tx, {
    actor,
    salesReturn: before,
    lines: decided.map((d) => ({ shipmentLineId: d.shipmentLineId, lotId: d.lotId, qty: d.qty, disposition: d.disposition })),
    recognizedOn: seoulDate(now),
    today: seoulDate(now),
    now,
  });
  await writeAudit(tx, {
    actor,
    action: "status",
    entityTable: "sales_return",
    entityId: before.id,
    before: { status: before.status },
    after: { status: "inspected", invoiceNo: invoice?.invoiceNo ?? null, lines: decided.map((d) => ({ lineId: d.id, disposition: d.disposition, warehouseId: d.warehouseId, qty: d.qty })) },
  });
  return { restocked: restock.length, scrapped: decided.length - restock.length };
}
