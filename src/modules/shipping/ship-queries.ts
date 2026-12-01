import { and, asc, desc, eq, inArray, lt, lte, sql, type SQL } from "drizzle-orm";
import {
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
  type PartnerRegion,
  type ReturnDisposition,
  type SalesReturnKind,
  type SalesReturnStatus,
  type ShipmentKind,
  type ShipmentStatus,
  type StatementSnapshot,
} from "@/db/schema";
import { addDays, seoulDate } from "@/lib/clock";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toAmount, toQty } from "@/lib/decimal";
import { getSetting } from "@/lib/settings";
import { compareFefo, getAvailableQty, isLotAvailable, loadLotBalances, resolveScan } from "@/modules/inventory/queries";
import { shipmentReservationsExcluding } from "@/modules/inventory/reservation";
import { DEFAULT_DELIVERY_ALERT_DAYS, DELIVERY_ALERT_DAYS_KEY, trackingUrl } from "./labels";
import { getShippedAndPlanned } from "./queries";

/**
 * 출고 화면·패드·현황판의 조회(M9). 읽기 전용이고 날짜가 들어가는 판정은 asOf 를 받는다.
 * 금액(명세서 합계·매출)은 호출하는 쪽이 `includeAmount: can(user, "view_amount")` 를 넘겼을 때만 채운다.
 * `queries.ts`(발주 모듈이 가져다 쓰는 잎 파일)와 달리 이 파일은 재고 조회를 읽는다.
 */

export async function getDeliveryAlertDays(db: DbOrTx = getDb()): Promise<number> {
  const value = await getSetting<number>(DELIVERY_ALERT_DAYS_KEY, db);
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : DEFAULT_DELIVERY_ALERT_DAYS;
}

export type ShipmentPickView = {
  id: number;
  lotId: number;
  lotNo: string;
  labelBarcode: string | null;
  expiresOn: string | null;
  manufacturedOn: string | null;
  warehouseId: number;
  warehouseName: string;
  allocatedQty: string;
  pickedQty: string;
  /** 이 스캔 실적에서 이미 반품 접수된 수량 */
  returnedQty: string;
};

export type ShipmentLineView = {
  id: number;
  salesOrderLineId: number | null;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  plannedQty: string;
  /** 스캔한 수량 합계 */
  picked: string;
  /** 계획 가운데 어느 LOT 에도 잡히지 않은 수량(미확정 출고만. 재고 부족) */
  unallocated: string;
  picks: ShipmentPickView[];
};

export type ShipmentView = {
  id: number;
  shipmentNo: string;
  kind: ShipmentKind;
  status: ShipmentStatus;
  partnerId: number;
  partnerName: string;
  orderId: number | null;
  orderNo: string | null;
  salesReturnId: number | null;
  plannedOn: string;
  shipTo: string | null;
  deliveryMethod: DeliveryMethod | null;
  carrier: string | null;
  trackingNo: string | null;
  trackingUrl: string | null;
  deliveryStatus: DeliveryStatus;
  deliveredOn: string | null;
  isPartial: boolean;
  /** 출고 확정일(서울) */
  confirmedOn: string | null;
  /** 출고 누락: 미확정인데 예정일이 지났다 */
  overdue: boolean;
  /** 확정 뒤 기준 일수가 지나도록 배송 완료가 아니다 */
  deliveryLate: boolean;
  note: string | null;
  statementNo: string | null;
  /** 명세서 합계(부가세 포함)와 통화. view_amount 가 없으면 null */
  totalAmount: string | null;
  currency: string | null;
  returnCount: number;
  plannedTotal: string;
  pickedTotal: string;
  lines: ShipmentLineView[];
};

export type ShipmentFilter = { view?: "open" | "confirmed" | "all"; ids?: readonly number[]; plannedUntil?: string; limit?: number };
export const SHIPMENT_LIST_LIMIT = 200;

/** 출고 목록(줄·할당·스캔 포함). 미확정은 예정일 빠른 순, 그 밖은 최근 순. */
export async function listShipments(filter: ShipmentFilter, asOf: string, options: { includeAmount: boolean }, db: DbOrTx = getDb()): Promise<ShipmentView[]> {
  const conditions: (SQL | undefined)[] = [];
  const view = filter.view ?? "open";
  if (filter.ids) {
    if (filter.ids.length === 0) return [];
    conditions.push(inArray(shipment.id, [...filter.ids]));
  } else if (view === "open") conditions.push(inArray(shipment.status, ["planned", "picking"]));
  else if (view === "confirmed") conditions.push(eq(shipment.status, "confirmed"));
  if (filter.plannedUntil) conditions.push(lte(shipment.plannedOn, filter.plannedUntil));

  const heads = await db
    .select({ s: shipment, partnerName: partner.name, orderNo: salesOrder.orderNo, statementNo: transactionStatement.statementNo, snapshot: transactionStatement.snapshot })
    .from(shipment)
    .innerJoin(partner, eq(partner.id, shipment.partnerId))
    .leftJoin(salesOrder, eq(salesOrder.id, shipment.salesOrderId))
    .leftJoin(transactionStatement, eq(transactionStatement.shipmentId, shipment.id))
    .where(and(...conditions))
    .orderBy(...(view === "open" ? [asc(shipment.plannedOn), asc(shipment.id)] : [desc(shipment.id)]))
    .limit(filter.limit ?? SHIPMENT_LIST_LIMIT);
  if (heads.length === 0) return [];
  const ids = heads.map((h) => h.s.id);

  const lineRows = await db
    .select({ id: shipmentLine.id, shipmentId: shipmentLine.shipmentId, salesOrderLineId: shipmentLine.salesOrderLineId, itemId: item.id, itemCode: item.code, itemName: item.name, unit: item.unit, plannedQty: shipmentLine.plannedQty })
    .from(shipmentLine)
    .innerJoin(item, eq(item.id, shipmentLine.itemId))
    .where(inArray(shipmentLine.shipmentId, ids))
    .orderBy(asc(shipmentLine.id));
  const lineIds = lineRows.map((l) => l.id);
  const pickRows =
    lineIds.length === 0
      ? []
      : await db
          .select({
            id: shipmentPick.id,
            shipmentLineId: shipmentPick.shipmentLineId,
            lotId: lot.id,
            lotNo: lot.lotNo,
            labelBarcode: lot.labelBarcode,
            expiresOn: lot.expiresOn,
            manufacturedOn: lot.manufacturedOn,
            warehouseId: warehouse.id,
            warehouseName: warehouse.name,
            allocatedQty: shipmentPick.allocatedQty,
            pickedQty: shipmentPick.pickedQty,
            returnedQty: sql<string>`coalesce((select sum(rl.qty) from sales_return_line rl where rl.shipment_pick_id = "shipment_pick"."id"), 0)::numeric(14,3)::text`,
          })
          .from(shipmentPick)
          .innerJoin(lot, eq(lot.id, shipmentPick.lotId))
          .innerJoin(warehouse, eq(warehouse.id, shipmentPick.warehouseId))
          .where(inArray(shipmentPick.shipmentLineId, lineIds));
  const returnCounts = await db
    .select({ shipmentId: salesReturn.shipmentId, n: sql<number>`count(*)::int` })
    .from(salesReturn)
    .where(inArray(salesReturn.shipmentId, ids))
    .groupBy(salesReturn.shipmentId);
  const alertDays = await getDeliveryAlertDays(db);

  return heads.map(({ s, partnerName, orderNo, statementNo, snapshot }) => {
    const open = s.status === "planned" || s.status === "picking";
    const lines: ShipmentLineView[] = lineRows
      .filter((l) => l.shipmentId === s.id)
      .map((l) => {
        const picks = pickRows
          .filter((p) => p.shipmentLineId === l.id)
          .sort((a, b) => compareFefo(a, b) || a.warehouseId - b.warehouseId)
          .map((p) => ({ id: p.id, lotId: p.lotId, lotNo: p.lotNo, labelBarcode: p.labelBarcode, expiresOn: p.expiresOn, manufacturedOn: p.manufacturedOn, warehouseId: p.warehouseId, warehouseName: p.warehouseName, allocatedQty: p.allocatedQty, pickedQty: p.pickedQty, returnedQty: p.returnedQty }));
        const picked = picks.reduce((sum, p) => sum.plus(p.pickedQty), dec(0));
        const claimed = picks.reduce((sum, p) => sum.plus(dec(p.allocatedQty).gt(p.pickedQty) ? p.allocatedQty : p.pickedQty), dec(0));
        const unallocated = dec(l.plannedQty).minus(claimed);
        return { id: l.id, salesOrderLineId: l.salesOrderLineId, itemId: l.itemId, itemCode: l.itemCode, itemName: l.itemName, unit: l.unit, plannedQty: l.plannedQty, picked: toQty(picked), unallocated: toQty(open && unallocated.gt(0) ? unallocated : 0), picks };
      });
    const confirmedOn = s.confirmedAt ? seoulDate(s.confirmedAt) : null;
    const amounts = options.includeAmount && s.status === "confirmed" ? (snapshot as StatementSnapshot | null) : null;
    return {
      id: s.id,
      shipmentNo: s.shipmentNo,
      kind: s.kind,
      status: s.status,
      partnerId: s.partnerId,
      partnerName,
      orderId: s.salesOrderId,
      orderNo,
      salesReturnId: s.salesReturnId,
      plannedOn: s.plannedOn,
      shipTo: s.shipTo,
      deliveryMethod: s.deliveryMethod,
      carrier: s.carrier,
      trackingNo: s.trackingNo,
      trackingUrl: trackingUrl(s.carrier, s.trackingNo),
      deliveryStatus: s.deliveryStatus,
      deliveredOn: s.deliveredOn,
      isPartial: s.isPartial,
      confirmedOn,
      overdue: open && s.plannedOn < asOf,
      deliveryLate: s.status === "confirmed" && s.deliveryStatus !== "delivered" && confirmedOn !== null && addDays(confirmedOn, alertDays) < asOf,
      note: s.note,
      statementNo: s.status === "confirmed" ? statementNo : null,
      totalAmount: amounts?.totalAmount ?? null,
      currency: amounts?.currency ?? null,
      returnCount: returnCounts.find((r) => r.shipmentId === s.id)?.n ?? 0,
      plannedTotal: toQty(lines.reduce((sum, l) => sum.plus(l.plannedQty), dec(0))),
      pickedTotal: toQty(lines.reduce((sum, l) => sum.plus(l.picked), dec(0))),
      lines,
    };
  });
}

export async function getShipment(id: number, asOf: string, options: { includeAmount: boolean }, db: DbOrTx = getDb()): Promise<ShipmentView | null> {
  return (await listShipments({ ids: [id] }, asOf, options, db))[0] ?? null;
}

/** 거래명세서(확정된 출고만). 스냅샷 그대로다. */
export async function getStatement(shipmentId: number, db: DbOrTx = getDb()): Promise<{ statementNo: string; snapshot: StatementSnapshot } | null> {
  const [row] = await db
    .select({ statementNo: transactionStatement.statementNo, snapshot: transactionStatement.snapshot })
    .from(transactionStatement)
    .innerJoin(shipment, eq(shipment.id, transactionStatement.shipmentId))
    .where(and(eq(transactionStatement.shipmentId, shipmentId), eq(shipment.status, "confirmed")))
    .limit(1);
  return row ?? null;
}

// ───────────────────────── 출고계획을 세울 수 있는 발주 ─────────────────────────

export type ShippableLine = {
  lineId: number;
  lineNo: number;
  itemId: number;
  itemName: string;
  unit: string;
  qty: string;
  shipped: string;
  openPlanned: string;
  /** 지금 계획을 세울 수 있는 수량 = 발주 − 확정 출고 − 미확정 계획 */
  room: string;
  /** 품목의 가용재고(참고) */
  available: string;
  dueOn: string;
};
export type ShippableOrder = { orderId: number; orderNo: string; partnerName: string; region: PartnerRegion; dueOn: string; shipTo: string | null; lines: ShippableLine[] };

/** 진행 중인 발주 가운데 출고계획을 더 세울 수 있는 줄이 있는 것(납기 빠른 순). */
export async function listShippableOrders(asOf: string, db: DbOrTx = getDb()): Promise<ShippableOrder[]> {
  const rows = await db
    .select({
      orderId: salesOrder.id,
      orderNo: salesOrder.orderNo,
      partnerName: partner.name,
      region: partner.region,
      orderDueOn: salesOrder.dueOn,
      shipTo: salesOrder.shipTo,
      lineId: salesOrderLine.id,
      lineNo: salesOrderLine.lineNo,
      itemId: item.id,
      itemName: item.name,
      unit: item.unit,
      qty: salesOrderLine.qty,
      dueOn: sql<string>`coalesce(${salesOrderLine.dueOn}, ${salesOrder.dueOn})::text`,
    })
    .from(salesOrderLine)
    .innerJoin(salesOrder, eq(salesOrder.id, salesOrderLine.salesOrderId))
    .innerJoin(partner, eq(partner.id, salesOrder.partnerId))
    .innerJoin(item, eq(item.id, salesOrderLine.itemId))
    .where(and(eq(salesOrder.status, "confirmed"), eq(salesOrderLine.isCancelled, false)))
    .orderBy(asc(salesOrder.dueOn), asc(salesOrder.id), asc(salesOrderLine.lineNo));
  const progress = await getShippedAndPlanned(rows.map((r) => r.lineId), db);
  const available = await getAvailableQty([...new Set(rows.map((r) => r.itemId))], asOf, db);
  const out = new Map<number, ShippableOrder>();
  for (const r of rows) {
    const p = progress.get(r.lineId);
    const room = dec(r.qty).minus(p?.shipped ?? "0").minus(p?.openPlanned ?? "0");
    if (room.lte(0)) continue;
    const order = out.get(r.orderId) ?? { orderId: r.orderId, orderNo: r.orderNo, partnerName: r.partnerName, region: r.region, dueOn: r.orderDueOn, shipTo: r.shipTo, lines: [] };
    order.lines.push({ lineId: r.lineId, lineNo: r.lineNo, itemId: r.itemId, itemName: r.itemName, unit: r.unit, qty: r.qty, shipped: p?.shipped ?? toQty(0), openPlanned: p?.openPlanned ?? toQty(0), room: toQty(room), available: available.get(r.itemId) ?? toQty(0), dueOn: r.dueOn });
    out.set(r.orderId, order);
  }
  return [...out.values()];
}

// ───────────────────────── 반품·교환 ─────────────────────────

export type ReturnView = {
  id: number;
  returnNo: string;
  kind: SalesReturnKind;
  status: SalesReturnStatus;
  reason: string;
  note: string | null;
  shipmentId: number;
  shipmentNo: string;
  partnerName: string;
  createdOn: string;
  lines: { id: number; itemId: number; itemName: string; unit: string; lotNo: string; qty: string; disposition: ReturnDisposition | null; warehouseName: string | null }[];
  /** 이 반품에 딸린 교환 출고(취소 제외) */
  exchangeShipments: { id: number; shipmentNo: string; status: ShipmentStatus }[];
};

export async function listReturns(db: DbOrTx = getDb()): Promise<ReturnView[]> {
  const heads = await db
    .select({ r: salesReturn, shipmentNo: shipment.shipmentNo, partnerName: partner.name })
    .from(salesReturn)
    .innerJoin(shipment, eq(shipment.id, salesReturn.shipmentId))
    .innerJoin(partner, eq(partner.id, shipment.partnerId))
    .orderBy(desc(salesReturn.id))
    .limit(SHIPMENT_LIST_LIMIT);
  if (heads.length === 0) return [];
  const ids = heads.map((h) => h.r.id);
  const lines = await db
    .select({ id: salesReturnLine.id, salesReturnId: salesReturnLine.salesReturnId, itemId: item.id, itemName: item.name, unit: item.unit, lotNo: lot.lotNo, qty: salesReturnLine.qty, disposition: salesReturnLine.disposition, warehouseName: warehouse.name })
    .from(salesReturnLine)
    .innerJoin(shipmentPick, eq(shipmentPick.id, salesReturnLine.shipmentPickId))
    .innerJoin(lot, eq(lot.id, shipmentPick.lotId))
    .innerJoin(item, eq(item.id, shipmentPick.itemId))
    .leftJoin(warehouse, eq(warehouse.id, salesReturnLine.warehouseId))
    .where(inArray(salesReturnLine.salesReturnId, ids))
    .orderBy(asc(salesReturnLine.id));
  const exchanges = await db
    .select({ id: shipment.id, shipmentNo: shipment.shipmentNo, status: shipment.status, salesReturnId: shipment.salesReturnId })
    .from(shipment)
    .where(and(inArray(shipment.salesReturnId, ids), sql`${shipment.status} <> 'cancelled'`));
  return heads.map(({ r, shipmentNo, partnerName }) => ({
    id: r.id,
    returnNo: r.returnNo,
    kind: r.kind,
    status: r.status,
    reason: r.reason,
    note: r.note,
    shipmentId: r.shipmentId,
    shipmentNo,
    partnerName,
    createdOn: seoulDate(r.createdAt),
    lines: lines.filter((l) => l.salesReturnId === r.id).map((l) => ({ id: l.id, itemId: l.itemId, itemName: l.itemName, unit: l.unit, lotNo: l.lotNo, qty: l.qty, disposition: l.disposition, warehouseName: l.warehouseName })),
    exchangeShipments: exchanges.filter((e) => e.salesReturnId === r.id).map((e) => ({ id: e.id, shipmentNo: e.shipmentNo, status: e.status })),
  }));
}

// ───────────────────────── 패드 스캔 조회 ─────────────────────────

export type ShipScan =
  | { kind: "wrong_item"; itemName: string; lotNo: string }
  | { kind: "error"; message: string }
  | {
      kind: "ok";
      lotId: number;
      lotNo: string;
      expiresOn: string | null;
      itemName: string;
      unit: string;
      lineId: number;
      /** 이 줄에서 더 찍을 수 있는 수량 */
      room: string;
      /** 키패드에 미리 채울 수량 */
      suggestedQty: string;
      /** 선입선출 순서가 더 앞서고 아직 찍지 않은 자기 할당이 남은 LOT(있으면 경고) */
      olderLots: string[];
    };

/**
 * 출고 화면에서 찍은 라벨을 해석한다(읽기 전용. 화면에 보여 줄 판정이고, 기록할 때 service 가 품목 잠금 아래에서 다시 검사한다).
 */
export async function resolveShipScan(shipmentId: number, code: string, asOf: string, db: DbOrTx = getDb()): Promise<ShipScan> {
  const view = await getShipment(shipmentId, asOf, { includeAmount: false }, db);
  if (!view) return { kind: "error", message: "출고를 찾을 수 없습니다." };
  if (view.status === "confirmed" || view.status === "cancelled") return { kind: "error", message: "이미 확정됐거나 취소된 출고입니다." };
  const scan = await resolveScan(code, db);
  if (scan.kind === "unknown") return { kind: "error", message: `등록되지 않은 라벨입니다: ${code}` };
  if (scan.kind === "item") {
    if (!view.lines.some((l) => l.itemId === scan.itemId)) return { kind: "wrong_item", itemName: scan.itemName, lotNo: "" };
    return { kind: "error", message: "품목 바코드가 아니라 LOT 라벨을 찍어 주세요." };
  }
  const sameItem = view.lines.filter((l) => l.itemId === scan.itemId);
  if (sameItem.length === 0) return { kind: "wrong_item", itemName: scan.itemName, lotNo: scan.lotNo };
  if (scan.status !== "released") return { kind: "error", message: `LOT ${scan.lotNo} 은 출고할 수 없는 상태입니다(보류·격리·부적합).` };
  if (!isLotAvailable(scan, asOf)) return { kind: "error", message: `LOT ${scan.lotNo} 은 소비기한(${scan.expiresOn})이 지났습니다.` };

  const line = sameItem.find((l) => dec(l.plannedQty).gt(l.picked)) ?? sameItem[0];
  const room = dec(line.plannedQty).minus(line.picked);
  if (room.lte(0)) return { kind: "error", message: `${line.itemName} 은(는) 계획 수량을 모두 찍었습니다.` };
  const own = line.picks.filter((p) => p.lotId === scan.lotId);
  const ownSpare = own.reduce((sum, p) => sum.plus(dec(p.allocatedQty).gt(p.pickedQty) ? dec(p.allocatedQty).minus(p.pickedQty) : 0), dec(0));
  let spare = ownSpare;
  if (spare.lte(0)) {
    // 할당하지 않은 LOT: 현재고 − 다른 출고가 잡은 수량 − 이 출고가 이미 찍은 수량
    const reader = shipmentReservationsExcluding(shipmentId);
    for (const b of await loadLotBalances({ lotIds: [scan.lotId] }, db)) {
      const others = await reader(db, { itemId: scan.itemId, lotId: scan.lotId, warehouseId: b.warehouseId, excludeRefs: [] });
      const mine = view.lines.flatMap((l) => l.picks).filter((p) => p.lotId === scan.lotId && p.warehouseId === b.warehouseId).reduce((sum, p) => sum.plus(dec(p.allocatedQty).gt(p.pickedQty) ? p.allocatedQty : p.pickedQty), dec(0));
      const free = dec(b.qty).minus(others).minus(mine);
      if (free.gt(spare)) spare = free;
    }
    if (spare.lte(0)) return { kind: "error", message: `LOT ${scan.lotNo} 은 다른 출고에 잡혀 있거나 남은 재고가 없습니다.` };
  }
  const me = { expiresOn: scan.expiresOn, manufacturedOn: null as string | null, lotId: scan.lotId };
  const [lotRow] = await db.select({ manufacturedOn: lot.manufacturedOn }).from(lot).where(eq(lot.id, scan.lotId)).limit(1);
  me.manufacturedOn = lotRow?.manufacturedOn ?? null;
  const olderLots = [...new Set(line.picks.filter((p) => p.lotId !== scan.lotId && dec(p.allocatedQty).gt(p.pickedQty) && compareFefo(p, me) < 0).map((p) => p.lotNo))];
  return {
    kind: "ok",
    lotId: scan.lotId,
    lotNo: scan.lotNo,
    expiresOn: scan.expiresOn,
    itemName: line.itemName,
    unit: line.unit,
    lineId: line.id,
    room: toQty(room),
    suggestedQty: toQty(spare.lt(room) ? spare : room),
    olderLots,
  };
}

// ───────────────────────── 현황판 ─────────────────────────

export type SalesBucket = { count: number; amountKrw: string | null };
export type ShippingSummary = {
  /** 오늘 출고 예정인 미확정 출고 */
  plannedToday: number;
  /** 출고 누락: 예정일이 지난 미확정 출고 */
  overdueOpen: number;
  /** 오늘 확정한 출고 */
  confirmedToday: number;
  /** 확정 뒤 기준 일수가 지나도록 배송 완료가 아닌 출고 */
  deliveryLate: number;
  deliveryAlertDays: number;
  /** 매출(출고 확정일 기준, 공급가 = 출고 수량 × 발주 단가 × 환율, 부가세 제외). 발주 출고만. view_amount 가 없으면 금액은 null */
  salesToday: SalesBucket;
  salesMonth: SalesBucket;
  /** 이번 달 매출 상위(금액 권한자만) */
  byPartner: { name: string; amountKrw: string }[] | null;
  byItem: { name: string; qty: string; unit: string; amountKrw: string }[] | null;
};

/** 현황판 출고·매출 요약. 매출은 출고 확정일(서울) 기준이다. */
export async function getShippingSummary(asOf: string, options: { includeAmount: boolean }, db: DbOrTx = getDb()): Promise<ShippingSummary> {
  const [open] = await db
    .select({
      plannedToday: sql<number>`count(*) filter (where ${shipment.plannedOn} = ${asOf})::int`,
      overdueOpen: sql<number>`count(*) filter (where ${shipment.plannedOn} < ${asOf})::int`,
    })
    .from(shipment)
    .where(inArray(shipment.status, ["planned", "picking"]));
  const alertDays = await getDeliveryAlertDays(db);
  const confirmedDate = sql<string>`(${shipment.confirmedAt} at time zone 'Asia/Seoul')::date`;
  const [late] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(shipment)
    .where(and(eq(shipment.status, "confirmed"), sql`${shipment.deliveryStatus} <> 'delivered'`, lt(confirmedDate, addDays(asOf, -alertDays))));

  const monthFrom = `${asOf.slice(0, 7)}-01`;
  const rows = await db
    .select({
      shipmentId: shipment.id,
      confirmedOn: sql<string>`${confirmedDate}::text`,
      partnerName: partner.name,
      itemName: item.name,
      unit: item.unit,
      qty: shipmentPick.pickedQty,
      amountKrw: sql<string>`(${shipmentPick.pickedQty} * coalesce(${salesOrderLine.unitPrice}, 0) * coalesce(${salesOrder.exchangeRate}, 1))::text`,
    })
    .from(shipmentPick)
    .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
    .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
    .innerJoin(partner, eq(partner.id, shipment.partnerId))
    .innerJoin(item, eq(item.id, shipmentPick.itemId))
    .leftJoin(salesOrderLine, eq(salesOrderLine.id, shipmentLine.salesOrderLineId))
    .leftJoin(salesOrder, eq(salesOrder.id, shipment.salesOrderId))
    .where(and(eq(shipment.status, "confirmed"), sql`${confirmedDate} >= ${monthFrom}::date`, sql`${confirmedDate} <= ${asOf}::date`));

  const bucket = (filter: (r: (typeof rows)[number]) => boolean): SalesBucket => {
    const mine = rows.filter(filter);
    return { count: new Set(mine.map((r) => r.shipmentId)).size, amountKrw: options.includeAmount ? toAmount(mine.reduce((s, r) => s.plus(r.amountKrw), dec(0))) : null };
  };
  const group = <K extends string>(key: (r: (typeof rows)[number]) => K) => {
    const map = new Map<K, { amount: ReturnType<typeof dec>; qty: ReturnType<typeof dec>; unit: string }>();
    for (const r of rows) {
      const g = map.get(key(r)) ?? { amount: dec(0), qty: dec(0), unit: r.unit };
      g.amount = g.amount.plus(r.amountKrw);
      g.qty = g.qty.plus(r.qty);
      map.set(key(r), g);
    }
    return [...map.entries()].sort((a, b) => b[1].amount.cmp(a[1].amount) || a[0].localeCompare(b[0])).slice(0, 5);
  };
  return {
    plannedToday: open?.plannedToday ?? 0,
    overdueOpen: open?.overdueOpen ?? 0,
    confirmedToday: bucket((r) => r.confirmedOn === asOf).count,
    deliveryLate: late?.n ?? 0,
    deliveryAlertDays: alertDays,
    salesToday: bucket((r) => r.confirmedOn === asOf),
    salesMonth: bucket(() => true),
    byPartner: options.includeAmount ? group((r) => r.partnerName).filter(([, g]) => g.amount.gt(0)).map(([name, g]) => ({ name, amountKrw: toAmount(g.amount) })) : null,
    byItem: options.includeAmount ? group((r) => r.itemName).filter(([, g]) => g.amount.gt(0)).map(([name, g]) => ({ name, qty: toQty(g.qty), unit: g.unit, amountKrw: toAmount(g.amount) })) : null,
  };
}
