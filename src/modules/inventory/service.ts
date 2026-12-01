import { and, asc, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import {
  bom,
  bomLine,
  item,
  itemBarcode,
  lot,
  stockLedger,
  warehouse,
  type LotOrigin,
  type LotStatus,
  type MoveType,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { isDateString } from "@/lib/clock";
import type { Tx } from "@/lib/db";
import { dec, formatQty, parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { UserError } from "@/lib/errors";
import { getIncompleteWorkOrderOfLot, listLotsWithOpenNonconformance } from "@/modules/production/queries";
import { currentReservationReader, listReservingShipmentNos, type ReservationReader } from "./reservation";
import { formatLotNo, isLotLabelShape, lotLabelValue, lotNoPrefix, nextLotSeq, suggestExpiresOn } from "./scan";
import { LOT_STATUS_TARGETS } from "./labels";
import type { ItemInput, WarehouseInput } from "./validators";

/**
 * 재고 모듈의 쓰기 로직.
 * - 품목·창고 마스터: 삭제는 없고 사용 중지로 남긴다.
 * - 재고 원장: `postMovement` 가 stock_ledger 에 쓰는 유일한 경로다(tests/unit/ledger-single-writer.test.ts 가 소스를 검사한다).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

// ───────────────────────── 품목 ─────────────────────────

async function listBarcodes(tx: Tx, itemId: number): Promise<string[]> {
  const rows = await tx
    .select({ barcode: itemBarcode.barcode })
    .from(itemBarcode)
    .where(eq(itemBarcode.itemId, itemId))
    .orderBy(asc(itemBarcode.id));
  return rows.map((r) => r.barcode);
}

/** 입력한 바코드 목록과 같아지도록 빠진 것은 지우고 새 것은 넣는다. 바코드는 전 품목에서 유일하다. */
async function syncBarcodes(tx: Tx, itemId: number, wanted: string[]): Promise<void> {
  const invalid = wanted.find((b) => !/^[0-9]+$/.test(b));
  if (invalid !== undefined) throw new UserError("바코드는 숫자만 입력할 수 있습니다.");
  // 숫자 10자리는 LOT 라벨 전용이다(스캔 파서가 길이로 품목 바코드와 LOT 라벨을 가른다 — ./scan.ts).
  if (wanted.some(isLotLabelShape)) throw new UserError("숫자 10자리 바코드는 LOT 라벨 전용이라 품목 바코드로 쓸 수 없습니다.");
  if (wanted.length > 0) {
    const taken = await tx
      .select({ barcode: itemBarcode.barcode, code: item.code })
      .from(itemBarcode)
      .innerJoin(item, eq(itemBarcode.itemId, item.id))
      .where(and(inArray(itemBarcode.barcode, wanted), ne(itemBarcode.itemId, itemId)))
      .limit(1);
    if (taken[0]) throw new UserError(`바코드 ${taken[0].barcode}는 품목 ${taken[0].code}에 이미 등록돼 있습니다.`);
  }
  const current = await listBarcodes(tx, itemId);
  const removed = current.filter((b) => !wanted.includes(b));
  const added = wanted.filter((b) => !current.includes(b));
  if (removed.length > 0) {
    await tx.delete(itemBarcode).where(and(eq(itemBarcode.itemId, itemId), inArray(itemBarcode.barcode, removed)));
  }
  if (added.length > 0) {
    await tx.insert(itemBarcode).values(added.map((barcode) => ({ itemId, barcode })));
  }
}

export async function saveItem(tx: Tx, args: { actor: Actor; input: ItemInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  const dup = await tx.select({ id: item.id }).from(item).where(eq(item.code, input.code)).limit(1);
  if (dup[0] && dup[0].id !== input.id) throw new UserError(`품목 코드 ${input.code}는 이미 쓰고 있습니다.`);

  const barcodes = [...new Set(input.barcodes)];
  const values = {
    code: input.code,
    name: input.name,
    itemType: input.itemType,
    category: input.category,
    unit: input.unit,
    spec: input.spec,
    storageCondition: input.storageCondition,
    safetyStock: input.safetyStock,
    shelfLifeDays: input.shelfLifeDays,
    showInBrochure: input.showInBrochure,
    brochureText: input.brochureText,
    note: input.note,
  };

  if (input.id === undefined) {
    const [created] = await tx.insert(item).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await syncBarcodes(tx, created.id, barcodes);
    await writeAudit(tx, {
      actor,
      action: "create",
      entityTable: "item",
      entityId: created.id,
      after: { ...created, barcodes: await listBarcodes(tx, created.id) },
    });
    return created.id;
  }

  const [before] = await tx.select().from(item).where(eq(item.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("품목을 찾을 수 없습니다.");
  const beforeBarcodes = await listBarcodes(tx, before.id);
  const [after] = await tx.update(item).set({ ...values, updatedAt: now }).where(eq(item.id, input.id)).returning();
  await syncBarcodes(tx, after.id, barcodes);
  await writeAudit(tx, {
    actor,
    action: "update",
    entityTable: "item",
    entityId: after.id,
    before: { ...before, barcodes: beforeBarcodes },
    after: { ...after, barcodes: await listBarcodes(tx, after.id) },
  });
  return after.id;
}

export async function setItemActive(tx: Tx, args: { actor: Actor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const { actor, id, isActive, now } = args;
  const [before] = await tx.select().from(item).where(eq(item.id, id)).for("update").limit(1);
  if (!before) throw new UserError("품목을 찾을 수 없습니다.");
  if (before.isActive === isActive) return;
  const [after] = await tx.update(item).set({ isActive, updatedAt: now }).where(eq(item.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "item", entityId: id, before, after });
}

// ───────────────────────── 창고 ─────────────────────────

export async function saveWarehouse(tx: Tx, args: { actor: Actor; input: WarehouseInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  const dup = await tx.select({ id: warehouse.id }).from(warehouse).where(eq(warehouse.code, input.code)).limit(1);
  if (dup[0] && dup[0].id !== input.id) throw new UserError(`창고 코드 ${input.code}는 이미 쓰고 있습니다.`);

  const values = { code: input.code, name: input.name, storageCondition: input.storageCondition };
  if (input.id === undefined) {
    const [created] = await tx.insert(warehouse).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "warehouse", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(warehouse).where(eq(warehouse.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("창고를 찾을 수 없습니다.");
  const [after] = await tx.update(warehouse).set({ ...values, updatedAt: now }).where(eq(warehouse.id, input.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "warehouse", entityId: after.id, before, after });
  return after.id;
}

export async function setWarehouseActive(tx: Tx, args: { actor: Actor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const { actor, id, isActive, now } = args;
  const [before] = await tx.select().from(warehouse).where(eq(warehouse.id, id)).for("update").limit(1);
  if (!before) throw new UserError("창고를 찾을 수 없습니다.");
  if (before.isActive === isActive) return;
  const [after] = await tx.update(warehouse).set({ isActive, updatedAt: now }).where(eq(warehouse.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "warehouse", entityId: id, before, after });
}

// ───────────────────────── 재고 원장 ─────────────────────────

/** 원장 기록의 행위자. 시드 등 시스템 작업은 null. */
export type LedgerActor = Actor | null;

const INBOUND_TYPES: ReadonlySet<MoveType> = new Set(["opening", "purchase_receipt", "production_receipt", "sales_return", "transfer_in"]);
const OUTBOUND_TYPES: ReadonlySet<MoveType> = new Set(["production_issue", "shipment_issue", "transfer_out", "scrap"]);
/** 사유가 반드시 있어야 하는 이동 */
const REASON_REQUIRED: ReadonlySet<MoveType> = new Set(["adjust", "scrap"]);
const MAX_QTY = "100000000000"; // numeric(14,3) 의 정수부 11자리

export type MovementRef = { table: string; id: number };

export type MovementLine = {
  itemId: number;
  lotId: number;
  warehouseId: number;
  /** 부호 있는 수량 문자열(입고 +, 출고 −). 소수 3자리까지. */
  qty: string;
  moveType: MoveType;
  /** 원천 문서 줄(material_consumption.id, shipment_pick.id …). 기초재고·조정·폐기·창고 이동은 비운다. */
  ref?: MovementRef | null;
  reason?: string | null;
};

export type PostedMovement = {
  id: number;
  itemId: number;
  lotId: number;
  warehouseId: number;
  qty: string;
  moveType: MoveType;
  refTable: string | null;
  refId: number | null;
  /** true 면 같은 원천 문서 줄이 이미 기록돼 있어 새로 쓰지 않고 기존 행을 돌려준 것이다. */
  replayed: boolean;
};

export type LockedItem = { id: number; code: string; name: string; unit: string; shelfLifeDays: number | null; isActive: boolean };

/**
 * 품목 행을 id 오름차순으로 `FOR UPDATE` 잠근다. 재고를 바꾸거나 재고를 보고 판단하는 모든 흐름의 첫 문장이다.
 *
 * - 같은 품목의 재고 변경이 직렬화된다. 잠금을 얻은 **다음 문장**은 READ COMMITTED 에서 새 스냅샷을 받으므로
 *   앞선 트랜잭션이 커밋한 원장 행을 본다(동시 차감이 같은 잔고를 두 번 쓰지 못한다).
 * - 항상 id 순으로 잠그므로 여러 품목을 서로 다른 순서로 다루는 트랜잭션끼리 교착하지 않는다.
 * - LOT 을 만드는 흐름은 lot INSERT **전에** 이 함수를 불러야 한다. lot 의 FK 가 품목 행에 KEY SHARE 잠금을 걸기 때문에,
 *   두 트랜잭션이 각자 LOT 을 넣은 뒤 FOR UPDATE 로 올리려 하면 서로를 기다린다.
 * - 한 트랜잭션에서 여러 번 불러도 되지만, 두 번째 호출이 처음보다 작은 id 를 새로 잠그면 순서 보장이 깨진다.
 *   여러 품목을 다루는 흐름은 처음에 전부 한 번에 잠근다.
 */
export async function lockItems(tx: Tx, itemIds: readonly number[]): Promise<Map<number, LockedItem>> {
  const ids = [...new Set(itemIds)].sort((a, b) => a - b);
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: item.id, code: item.code, name: item.name, unit: item.unit, shelfLifeDays: item.shelfLifeDays, isActive: item.isActive })
    .from(item)
    .where(inArray(item.id, ids))
    .orderBy(asc(item.id))
    .for("update");
  if (rows.length !== ids.length) throw new UserError("품목을 찾을 수 없습니다.");
  return new Map(rows.map((r) => [r.id, r]));
}

export const balanceKey = (lotId: number, warehouseId: number): string => `${lotId}:${warehouseId}`;
const refKey = (moveType: string, table: string, id: number): string => `${moveType}|${table}|${id}`;

/** (LOT, 창고)별 원장 합계. 품목 잠금을 얻은 뒤의 새 문장으로 불러야 한다. */
export async function readBalances(tx: Tx, lotIds: readonly number[]): Promise<Map<string, string>> {
  const ids = [...new Set(lotIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ lotId: stockLedger.lotId, warehouseId: stockLedger.warehouseId, qty: sql<string>`sum(${stockLedger.qty})` })
    .from(stockLedger)
    .where(inArray(stockLedger.lotId, ids))
    .groupBy(stockLedger.lotId, stockLedger.warehouseId);
  return new Map(rows.map((r) => [balanceKey(r.lotId, r.warehouseId), r.qty]));
}

function parseSignedQty(line: MovementLine) {
  const qty = parseDecimal(line.qty);
  if (qty === null) throw new UserError("수량을 숫자로 입력해 주세요.");
  if (qty.eq(0)) throw new UserError("수량은 0 일 수 없습니다.");
  if (!qty.round(3, 0).eq(qty)) throw new UserError("수량은 소수 셋째 자리까지 입력할 수 있습니다.");
  if (qty.abs().gte(MAX_QTY)) throw new UserError("수량이 너무 큽니다.");
  if (INBOUND_TYPES.has(line.moveType) && qty.lt(0)) throw new UserError("입고 수량은 0 보다 커야 합니다.");
  if (OUTBOUND_TYPES.has(line.moveType) && qty.gt(0)) throw new UserError("출고 수량은 음수로 기록해야 합니다.");
  if (!INBOUND_TYPES.has(line.moveType) && !OUTBOUND_TYPES.has(line.moveType) && line.moveType !== "adjust") {
    throw new UserError("알 수 없는 이동 유형입니다.");
  }
  return qty;
}

/**
 * 재고 원장에 이동을 기록한다. **stock_ledger 에 쓰는 유일한 경로다.**
 *
 * 순서(바꾸지 않는다)
 *  1. 관련 품목 행을 id 오름차순으로 `SELECT … FOR UPDATE`.
 *  2. (새 문장) 원천 문서 줄 `(move_type, ref_table, ref_id)` 이 이미 기록돼 있으면 그 행을 그대로 돌려준다(재전송 멱등).
 *     잔고 검사보다 먼저 한다 — 이미 처리된 차감의 재전송이 "재고 부족"으로 바뀌면 안 된다.
 *  3. (새 문장) LOT·창고별 원장 합계를 읽어, 이번 호출의 증감을 (LOT, 창고)별로 합친 뒤 음수가 되면 `UserError`.
 *     감소분은 다른 미확정 출고에 잡힌 수량(`reservedByOthers`)도 침범하지 못한다.
 *  4. INSERT + 감사 로그 1건.
 *
 * 한 문서가 여러 품목·LOT 을 움직이면 줄을 **한 번의 호출에 모두** 넘긴다(창고 이동의 −/+ 포함). 줄마다 따로 부르면
 * 품목 잠금 순서가 호출 순서를 따라가 교착할 수 있다.
 *
 * 부호: 입고 유형은 +, 출고 유형은 −, adjust 는 양쪽. 조정·폐기는 사유가 필수다.
 * LOT 의 상태·만료는 여기서 보지 않는다(보류 LOT 폐기처럼 허용되는 이동이 있다). 생산 투입·출고처럼 "출고 가능 LOT 만"이어야 하는
 * 흐름은 호출하는 쪽이 `queries.ts` 의 가용 판정을 품목 잠금 아래에서 확인한다.
 */
export async function postMovement(
  tx: Tx,
  args: {
    actor: LedgerActor;
    lines: readonly MovementLine[];
    /** 이동 시각(업무 시계). 호출하는 쪽이 `await now()` 를 넘긴다. */
    movedAt: Date;
    /** "다른 미확정 출고에 잡힌 수량" 훅. 생략하면 등록된 전역 훅(M9 전에는 0). */
    reservedByOthers?: ReservationReader;
  },
): Promise<PostedMovement[]> {
  const { actor, movedAt } = args;
  if (args.lines.length === 0) throw new UserError("이동할 내용이 없습니다.");

  const lines = args.lines.map((line) => {
    const qty = parseSignedQty(line);
    const reason = line.reason?.trim() || null;
    if (REASON_REQUIRED.has(line.moveType) && reason === null) throw new UserError("사유를 입력해 주세요.");
    const ref = line.ref ?? null;
    if (ref && (!ref.table || !Number.isInteger(ref.id) || ref.id < 1)) throw new Error("원천 문서 참조가 올바르지 않습니다.");
    return { ...line, qty, reason, ref };
  });
  const seenRefs = new Set<string>();
  for (const line of lines) {
    if (!line.ref) continue;
    const key = refKey(line.moveType, line.ref.table, line.ref.id);
    if (seenRefs.has(key)) throw new Error(`같은 원천 문서 줄이 한 호출에 두 번 들어 있습니다: ${key}`);
    seenRefs.add(key);
  }

  // 1. 품목 잠금(id 오름차순)
  await lockItems(tx, lines.map((l) => l.itemId));

  // 2. 재전송 확인(새 문장)
  const existingByRef = new Map<string, PostedMovement>();
  const refLines = lines.filter((l) => l.ref);
  if (refLines.length > 0) {
    const found = await tx
      .select()
      .from(stockLedger)
      .where(
        or(
          ...refLines.map((l) =>
            and(eq(stockLedger.moveType, l.moveType), eq(stockLedger.refTable, l.ref!.table), eq(stockLedger.refId, l.ref!.id)),
          ),
        ),
      );
    for (const row of found) {
      existingByRef.set(refKey(row.moveType, row.refTable!, row.refId!), {
        id: row.id,
        itemId: row.itemId,
        lotId: row.lotId,
        warehouseId: row.warehouseId,
        qty: row.qty,
        moveType: row.moveType,
        refTable: row.refTable,
        refId: row.refId,
        replayed: true,
      });
    }
  }
  const results: (PostedMovement | null)[] = lines.map((line) => {
    if (!line.ref) return null;
    const existing = existingByRef.get(refKey(line.moveType, line.ref.table, line.ref.id));
    if (!existing) return null;
    const same =
      existing.itemId === line.itemId && existing.lotId === line.lotId && existing.warehouseId === line.warehouseId && dec(existing.qty).eq(line.qty);
    if (!same) throw new UserError("같은 문서가 다른 내용으로 이미 재고에 기록돼 있습니다.");
    return existing;
  });

  const fresh = lines.map((line, index) => ({ line, index })).filter(({ index }) => results[index] === null);
  if (fresh.length === 0) return results as PostedMovement[];

  // LOT·창고 확인(원장의 복합 FK 가 막기 전에 사용자 문구로)
  const lotIds = [...new Set(fresh.map(({ line }) => line.lotId))];
  const lots = await tx.select({ id: lot.id, itemId: lot.itemId, lotNo: lot.lotNo }).from(lot).where(inArray(lot.id, lotIds));
  const lotById = new Map(lots.map((l) => [l.id, l]));
  const warehouseIds = [...new Set(fresh.map(({ line }) => line.warehouseId))];
  const warehouses = await tx.select({ id: warehouse.id }).from(warehouse).where(inArray(warehouse.id, warehouseIds));
  const knownWarehouses = new Set(warehouses.map((w) => w.id));
  for (const { line } of fresh) {
    const lotRow = lotById.get(line.lotId);
    if (!lotRow) throw new UserError("LOT 을 찾을 수 없습니다.");
    if (lotRow.itemId !== line.itemId) throw new UserError(`LOT ${lotRow.lotNo} 은 다른 품목의 LOT 입니다.`);
    if (!knownWarehouses.has(line.warehouseId)) throw new UserError("창고를 찾을 수 없습니다.");
  }

  // 3. 잔고 확인(새 문장). 이번 호출의 증감을 (LOT, 창고)별로 합쳐서 본다.
  const balances = await readBalances(tx, lotIds);
  const net = new Map<string, { itemId: number; lotId: number; warehouseId: number; delta: ReturnType<typeof dec>; refs: { moveType: MoveType; table: string; id: number }[] }>();
  for (const { line } of fresh) {
    const key = balanceKey(line.lotId, line.warehouseId);
    const entry = net.get(key) ?? { itemId: line.itemId, lotId: line.lotId, warehouseId: line.warehouseId, delta: dec(0), refs: [] };
    entry.delta = entry.delta.plus(line.qty);
    if (line.ref) entry.refs.push({ moveType: line.moveType, table: line.ref.table, id: line.ref.id });
    net.set(key, entry);
  }
  const reservedByOthers = args.reservedByOthers ?? currentReservationReader();
  for (const [key, entry] of net) {
    if (entry.delta.gte(0)) continue;
    const balance = dec(balances.get(key) ?? "0");
    const lotNo = lotById.get(entry.lotId)!.lotNo;
    const needed = entry.delta.abs();
    if (balance.lt(needed)) {
      throw new UserError(`재고가 부족합니다. LOT ${lotNo}: 현재고 ${formatQty(balance)}, 요청 ${formatQty(needed)}`);
    }
    const reserved = dec(await reservedByOthers(tx, { itemId: entry.itemId, lotId: entry.lotId, warehouseId: entry.warehouseId, excludeRefs: entry.refs }));
    if (reserved.lt(0)) throw new Error("reservedByOthers 는 음수를 돌려줄 수 없습니다.");
    if (balance.minus(reserved).lt(needed)) {
      // 어느 출고가 잡고 있는지와 푸는 방법을 함께 알려 준다(보류·만료된 LOT 을 폐기·조정하려는 사람이 다음에 할 일을 알 수 있게).
      const holders = await listReservingShipmentNos(tx, { itemId: entry.itemId, lotId: entry.lotId, warehouseId: entry.warehouseId, excludeRefs: entry.refs });
      const guide = holders.length > 0 ? ` 잡고 있는 출고: ${holders.join(", ")}. 출고 화면에서 그 출고를 "다시 할당"하거나 취소한 뒤 다시 시도해 주세요.` : "";
      throw new UserError(
        `다른 출고에 잡힌 재고입니다. LOT ${lotNo}: 현재고 ${formatQty(balance)}, 다른 출고 할당 ${formatQty(reserved)}, 요청 ${formatQty(needed)}.${guide}`,
      );
    }
  }

  // 4. 기록
  const inserted = await tx
    .insert(stockLedger)
    .values(
      fresh.map(({ line }) => ({
        itemId: line.itemId,
        lotId: line.lotId,
        warehouseId: line.warehouseId,
        qty: toQty(line.qty),
        moveType: line.moveType,
        refTable: line.ref?.table ?? null,
        refId: line.ref?.id ?? null,
        reason: line.reason,
        actorUserId: actor?.id ?? null,
        actingEmployeeId: actor?.actingEmployeeId ?? null,
        movedAt,
      })),
    )
    .returning();
  fresh.forEach(({ index }, i) => {
    const row = inserted[i];
    results[index] = {
      id: row.id,
      itemId: row.itemId,
      lotId: row.lotId,
      warehouseId: row.warehouseId,
      qty: row.qty,
      moveType: row.moveType,
      refTable: row.refTable,
      refId: row.refId,
      replayed: false,
    };
  });
  await writeAudit(tx, {
    actor,
    action: "create",
    entityTable: "stock_ledger",
    entityId: inserted[0].id,
    after: inserted.map((r) => ({ id: r.id, itemId: r.itemId, lotId: r.lotId, warehouseId: r.warehouseId, qty: r.qty, moveType: r.moveType, refTable: r.refTable, refId: r.refId })),
    reason: fresh.find(({ line }) => line.reason)?.line.reason ?? null,
  });
  return results as PostedMovement[];
}

// ───────────────────────── LOT ─────────────────────────

export type NewLot = {
  itemId: number;
  /** 제조일자. 모르면 null */
  manufacturedOn?: string | null;
  /** 소비기한. undefined 면 제조일 + 품목 기준일수로 자동 제안, null 이면 없음으로 저장 */
  expiresOn?: string | null;
  status: LotStatus;
  origin: LotOrigin;
  unitCost?: string | null;
  supplierLotNo?: string | null;
  note?: string | null;
  /** 직접 정한 LOT 번호. 없으면 {품목코드}-{YYMMDD}-{seq} 로 만든다. */
  lotNo?: string | null;
  /**
   * 생산 LOT 이면 그 생산지시(M7). origin 은 "production", 제조일자는 필수다(DB CHECK).
   * (생산지시, 제조일자)당 LOT 은 1개뿐이므로(`lot_work_order_day_uq`) 부르기 전에 품목 잠금 아래에서 기존 LOT 을 먼저 찾는다.
   */
  workOrderId?: number | null;
};

export type CreatedLot = { id: number; itemId: number; lotNo: string; labelBarcode: string; manufacturedOn: string | null; expiresOn: string | null };

/** 품목 잠금을 이미 쥔 상태에서 LOT 한 건을 만든다(내부용). */
async function insertLot(tx: Tx, args: { actor: LedgerActor; itemRow: LockedItem; input: NewLot; today: string; now: Date }): Promise<CreatedLot> {
  const { actor, itemRow, input, today, now } = args;
  const manufacturedOn = input.manufacturedOn ?? null;
  if (manufacturedOn !== null && !isDateString(manufacturedOn)) throw new UserError("제조일자 형식이 맞지 않습니다.");
  const expiresOn = input.expiresOn === undefined ? suggestExpiresOn(manufacturedOn, itemRow.shelfLifeDays) : input.expiresOn;
  if (expiresOn !== null && !isDateString(expiresOn)) throw new UserError("소비기한 형식이 맞지 않습니다.");
  if (manufacturedOn !== null && expiresOn !== null && expiresOn < manufacturedOn) {
    throw new UserError("소비기한은 제조일자보다 빠를 수 없습니다.");
  }
  let unitCost: string | null = null;
  if (input.unitCost !== undefined && input.unitCost !== null && input.unitCost !== "") {
    const parsed = parseDecimal(input.unitCost);
    if (parsed === null || parsed.lt(0)) throw new UserError("단가는 0 이상의 숫자로 입력해 주세요.");
    unitCost = toAmount(parsed);
  }

  let lotNo = input.lotNo?.trim() || null;
  if (lotNo !== null) {
    const dup = await tx.select({ id: lot.id }).from(lot).where(and(eq(lot.itemId, itemRow.id), eq(lot.lotNo, lotNo))).limit(1);
    if (dup.length > 0) throw new UserError(`LOT 번호 ${lotNo} 는 이 품목에 이미 있습니다.`);
  } else {
    // 품목 잠금 아래에서 순번을 정하므로 같은 품목의 동시 등록이 같은 번호를 받지 않는다.
    const dateForNo = manufacturedOn ?? today;
    const prefix = lotNoPrefix(itemRow.code, dateForNo);
    const sameDay = await tx
      .select({ lotNo: lot.lotNo })
      .from(lot)
      .where(and(eq(lot.itemId, itemRow.id), sql`starts_with(${lot.lotNo}, ${`${prefix}-`})`));
    lotNo = formatLotNo(itemRow.code, dateForNo, nextLotSeq(prefix, sameDay.map((r) => r.lotNo)));
  }

  const [created] = await tx
    .insert(lot)
    .values({
      itemId: itemRow.id,
      lotNo,
      manufacturedOn,
      expiresOn,
      status: input.status,
      unitCost,
      origin: input.origin,
      supplierLotNo: input.supplierLotNo?.trim() || null,
      note: input.note?.trim() || null,
      workOrderId: input.workOrderId ?? null,
      createdBy: actor?.id ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  // 라벨 값은 id 에서 만든다(숫자 10자리. 품목 바코드는 10자리를 쓸 수 없어 겹치지 않는다).
  const labelBarcode = lotLabelValue(created.id);
  await tx.update(lot).set({ labelBarcode }).where(eq(lot.id, created.id));
  await writeAudit(tx, { actor, action: "create", entityTable: "lot", entityId: created.id, after: { ...created, labelBarcode } });
  return { id: created.id, itemId: created.itemId, lotNo, labelBarcode, manufacturedOn, expiresOn };
}

/**
 * LOT 을 만든다(수량은 없다. 수량은 이어지는 postMovement 가 원장에 쓴다).
 * lot_no = {품목코드}-{YYMMDD}-{seq}(날짜는 제조일자, 모르면 today), label_barcode = 숫자 10자리,
 * 소비기한을 주지 않으면 제조일 + 품목의 소비기한 기준일수.
 */
export async function createLot(tx: Tx, args: { actor: LedgerActor; input: NewLot; today: string; now: Date }): Promise<CreatedLot> {
  const items = await lockItems(tx, [args.input.itemId]);
  return insertLot(tx, { ...args, itemRow: items.get(args.input.itemId)! });
}

export type ReceiveLine = {
  itemId: number;
  warehouseId: number;
  /** 0 보다 큰 수량 */
  qty: string;
  manufacturedOn?: string | null;
  expiresOn?: string | null;
  unitCost?: string | null;
  supplierLotNo?: string | null;
  note?: string | null;
  lotNo?: string | null;
  /** 구매 입고의 원천 문서 줄(purchase_receipt.id). 기초재고는 비운다. */
  ref?: MovementRef | null;
};

/** lotNo·expiresOn 은 이번 호출이 만든 LOT 의 값이다(재전송으로 돌려준 줄은 null). */
export type ReceivedStock = { lotId: number; lotNo: string | null; expiresOn: string | null; ledgerId: number; replayed: boolean };

/**
 * 입고: 줄마다 LOT 을 만들고 같은 트랜잭션에서 원장에 + 를 쓴다.
 * - kind "opening": 기초재고(origin opening, move_type opening). LOT 은 바로 출고 가능(released).
 * - kind "purchase": 구매 입고(origin purchase, move_type purchase_receipt). 화면은 M8. 원천 문서 줄(ref)이 이미 기록돼 있으면
 *   LOT 을 다시 만들지 않고 기존 결과를 돌려준다.
 * 사용 중지된 품목·창고로는 입고하지 않는다.
 */
export async function receiveStock(
  tx: Tx,
  args: { actor: LedgerActor; kind: "opening" | "purchase"; status?: LotStatus; lines: readonly ReceiveLine[]; today: string; now: Date },
): Promise<ReceivedStock[]> {
  const { actor, kind, lines, today, now } = args;
  if (lines.length === 0) throw new UserError("등록할 줄이 없습니다.");
  const moveType: MoveType = kind === "opening" ? "opening" : "purchase_receipt";
  const origin: LotOrigin = kind === "opening" ? "opening" : "purchase";
  const status: LotStatus = args.status ?? "released";

  // LOT INSERT 보다 먼저, 모든 줄의 품목을 한 번에 잠근다.
  const items = await lockItems(tx, lines.map((l) => l.itemId));
  const warehouseIds = [...new Set(lines.map((l) => l.warehouseId))];
  const warehouses = await tx.select({ id: warehouse.id, name: warehouse.name, isActive: warehouse.isActive }).from(warehouse).where(inArray(warehouse.id, warehouseIds));
  const warehouseById = new Map(warehouses.map((w) => [w.id, w]));

  const replayed = new Map<number, ReceivedStock>();
  const refLines = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.ref);
  if (refLines.length > 0) {
    const found = await tx
      .select({ id: stockLedger.id, lotId: stockLedger.lotId, refTable: stockLedger.refTable, refId: stockLedger.refId })
      .from(stockLedger)
      .where(and(eq(stockLedger.moveType, moveType), or(...refLines.map(({ line }) => and(eq(stockLedger.refTable, line.ref!.table), eq(stockLedger.refId, line.ref!.id))))));
    for (const { line, index } of refLines) {
      const hit = found.find((f) => f.refTable === line.ref!.table && f.refId === line.ref!.id);
      if (hit) replayed.set(index, { lotId: hit.lotId, lotNo: null, expiresOn: null, ledgerId: hit.id, replayed: true });
    }
  }

  const created: { index: number; lot: CreatedLot; movement: MovementLine }[] = [];
  for (const [index, line] of lines.entries()) {
    if (replayed.has(index)) continue;
    const itemRow = items.get(line.itemId)!;
    if (!itemRow.isActive) throw new UserError(`${itemRow.name} 은(는) 사용 중지된 품목입니다.`);
    const wh = warehouseById.get(line.warehouseId);
    if (!wh) throw new UserError("창고를 찾을 수 없습니다.");
    if (!wh.isActive) throw new UserError(`${wh.name} 은(는) 사용 중지된 창고입니다.`);
    const qty = parseDecimal(line.qty);
    if (qty === null || qty.lte(0)) throw new UserError(`${itemRow.name}: 수량은 0 보다 큰 숫자로 입력해 주세요.`);
    const newLot = await insertLot(tx, {
      actor,
      itemRow,
      input: {
        itemId: line.itemId,
        manufacturedOn: line.manufacturedOn ?? null,
        expiresOn: line.expiresOn,
        status,
        origin,
        unitCost: line.unitCost,
        supplierLotNo: line.supplierLotNo,
        note: line.note,
        lotNo: line.lotNo,
      },
      today,
      now,
    });
    created.push({
      index,
      lot: newLot,
      movement: { itemId: line.itemId, lotId: newLot.id, warehouseId: line.warehouseId, qty: line.qty, moveType, ref: line.ref ?? null },
    });
  }
  const posted = created.length > 0 ? await postMovement(tx, { actor, lines: created.map((c) => c.movement), movedAt: now }) : [];
  const out: ReceivedStock[] = [];
  for (const index of lines.keys()) {
    const again = replayed.get(index);
    if (again) {
      out.push(again);
      continue;
    }
    const position = created.findIndex((c) => c.index === index);
    out.push({ lotId: created[position].lot.id, lotNo: created[position].lot.lotNo, expiresOn: created[position].lot.expiresOn, ledgerId: posted[position].id, replayed: false });
  }
  return out;
}

async function loadLot(tx: Tx, lotId: number) {
  const [row] = await tx.select().from(lot).where(eq(lot.id, lotId)).limit(1);
  if (!row) throw new UserError("LOT 을 찾을 수 없습니다.");
  return row;
}

function requireReason(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (text === "") throw new UserError("사유를 입력해 주세요.");
  return text;
}

function requirePositiveQty(value: string) {
  const qty = parseDecimal(value);
  if (qty === null || qty.lte(0)) throw new UserError("수량은 0 보다 큰 숫자로 입력해 주세요.");
  return qty;
}

/**
 * 재고 조정(사유 필수). 수량 칸을 직접 고치는 것이 아니라 원장에 adjust 행을 더한다.
 * - mode "delta": 늘리거나 줄일 양(부호 있음).
 * - mode "counted": 실사 수량. 품목 잠금 아래에서 현재고를 다시 읽어 차이만큼 기록한다(세는 동안의 입출고와 어긋나지 않게).
 */
export async function adjustStock(
  tx: Tx,
  args: { actor: LedgerActor; lotId: number; warehouseId: number; mode: "delta" | "counted"; qty: string; reason: string; now: Date },
): Promise<PostedMovement> {
  const reason = requireReason(args.reason);
  const lotRow = await loadLot(tx, args.lotId);
  await lockItems(tx, [lotRow.itemId]);
  let delta = parseDecimal(args.qty);
  if (delta === null) throw new UserError("수량을 숫자로 입력해 주세요.");
  if (args.mode === "counted") {
    if (delta.lt(0)) throw new UserError("실사 수량은 0 이상이어야 합니다.");
    const balances = await readBalances(tx, [args.lotId]);
    delta = delta.minus(balances.get(balanceKey(args.lotId, args.warehouseId)) ?? "0");
    if (delta.eq(0)) throw new UserError("실사 수량이 현재고와 같아 조정할 것이 없습니다.");
  }
  if (delta.eq(0)) throw new UserError("조정 수량은 0 일 수 없습니다.");
  const [posted] = await postMovement(tx, {
    actor: args.actor,
    lines: [{ itemId: lotRow.itemId, lotId: args.lotId, warehouseId: args.warehouseId, qty: delta.toString(), moveType: "adjust", reason }],
    movedAt: args.now,
  });
  return posted;
}

/** 창고 간 이동(사유 필수): 같은 트랜잭션·같은 호출에서 보내는 창고 − 와 받는 창고 + 를 쓴다. */
export async function transferStock(
  tx: Tx,
  args: { actor: LedgerActor; lotId: number; fromWarehouseId: number; toWarehouseId: number; qty: string; reason: string; now: Date },
): Promise<PostedMovement[]> {
  const reason = requireReason(args.reason);
  const qty = requirePositiveQty(args.qty);
  if (args.fromWarehouseId === args.toWarehouseId) throw new UserError("보내는 창고와 받는 창고가 같습니다.");
  const lotRow = await loadLot(tx, args.lotId);
  await lockItems(tx, [lotRow.itemId]);
  const [target] = await tx.select({ name: warehouse.name, isActive: warehouse.isActive }).from(warehouse).where(eq(warehouse.id, args.toWarehouseId)).limit(1);
  if (!target) throw new UserError("받는 창고를 찾을 수 없습니다.");
  if (!target.isActive) throw new UserError(`${target.name} 은(는) 사용 중지된 창고입니다.`);
  const base = { itemId: lotRow.itemId, lotId: args.lotId, reason };
  return postMovement(tx, {
    actor: args.actor,
    lines: [
      { ...base, warehouseId: args.fromWarehouseId, qty: qty.times(-1).toString(), moveType: "transfer_out" },
      { ...base, warehouseId: args.toWarehouseId, qty: qty.toString(), moveType: "transfer_in" },
    ],
    movedAt: args.now,
  });
}

/** 폐기(사유 필수) */
export async function scrapStock(
  tx: Tx,
  args: { actor: LedgerActor; lotId: number; warehouseId: number; qty: string; reason: string; now: Date },
): Promise<PostedMovement> {
  const reason = requireReason(args.reason);
  const qty = requirePositiveQty(args.qty);
  const lotRow = await loadLot(tx, args.lotId);
  const [posted] = await postMovement(tx, {
    actor: args.actor,
    lines: [{ itemId: lotRow.itemId, lotId: args.lotId, warehouseId: args.warehouseId, qty: qty.times(-1).toString(), moveType: "scrap", reason }],
    movedAt: args.now,
  });
  return posted;
}

/**
 * LOT 상태 변경(보류·해제·부적합). 사유 필수, 감사 로그에 전·후 상태와 사유를 남긴다.
 *
 * 품목 잠금(lockItems) 아래에서 바꾼다. 출고 후보를 고르는 쪽(할당·예약, M9)이 같은 품목 잠금 아래에서 LOT 상태를 읽으므로,
 * 잠금 없이 바꾸면 "방금 보류한 LOT" 이 동시에 진행 중인 할당에 잡힐 수 있다. 순서는 품목 → LOT 이다(반대로 잠그지 않는다).
 *
 * 출고 가능(released)으로 바꾸는 모든 길에서 미해결 품질 부적합(`is_pass = false and verified_at is null`)이 남은 LOT 을 거부한다
 * (M7·M8 통합 때 붙임. 생산 쪽 잎 조회 `listLotsWithOpenNonconformance`). 부서장이 `/production`의 품질기록에서 확인(조치 메모)한 뒤에야 풀린다.
 *
 * 완료되지 않은 생산지시가 만든 LOT(격리 중)도 출고 가능으로 바꿀 수 없다(리뷰 D2). 풀리면 미검사 수량이 가용재고에 들어가고,
 * 그 지시의 계획 수량이 생산예정에도 남아 필요수량에서 두 번 빠진다. 격리 해제는 `completeWorkOrder` 한 길뿐이다.
 */
export const OPEN_NONCONFORMANCE_MESSAGE =
  "확인하지 않은 품질 부적합 기록이 있는 LOT 은 출고 가능으로 바꿀 수 없습니다. 생산 화면의 품질기록에서 부적합을 먼저 확인해 주세요.";

export const INCOMPLETE_WORK_ORDER_MESSAGE =
  "생산지시가 완료되지 않은 LOT 은 출고 가능으로 바꿀 수 없습니다. 현장에서 생산지시를 완료하면 품질 기록에 따라 출고 가능 또는 보류로 바뀝니다.";

export async function changeLotStatus(
  tx: Tx,
  args: {
    actor: LedgerActor;
    lotId: number;
    status: LotStatus;
    reason: string;
    now: Date;
    /** `completeWorkOrder` 만 넘긴다: 지금 완료 처리 중인 생산지시의 id. 그 지시의 LOT 에 한해 "완료 전 해제 금지"를 건너뛴다. */
    completingWorkOrderId?: number;
  },
): Promise<void> {
  const reason = requireReason(args.reason);
  if (!(LOT_STATUS_TARGETS as readonly string[]).includes(args.status)) throw new UserError("바꿀 수 없는 상태입니다.");
  // 품목을 알아내려고 잠금 없이 한 번 읽고(LOT 의 품목은 바뀌지 않는다), 품목 → LOT 순서로 잠근 뒤 다시 읽는다.
  const found = await loadLot(tx, args.lotId);
  await lockItems(tx, [found.itemId]);
  const [before] = await tx.select().from(lot).where(eq(lot.id, args.lotId)).for("update").limit(1);
  if (!before) throw new UserError("LOT 을 찾을 수 없습니다.");
  if (before.status === args.status) throw new UserError("이미 그 상태입니다.");
  if (args.status === "released") {
    // 완료되지 않은 생산지시의 LOT 은 여기서 풀 수 없다(보류·부적합으로 바꾸는 것은 된다). 품목 잠금 뒤에 지시를 읽는다.
    const openOrder = await getIncompleteWorkOrderOfLot(args.lotId, tx);
    if (openOrder && openOrder.id !== args.completingWorkOrderId) {
      throw new UserError(`${INCOMPLETE_WORK_ORDER_MESSAGE} (생산지시 ${openOrder.woNo})`);
    }
    if ((await listLotsWithOpenNonconformance([args.lotId], tx)).has(args.lotId)) throw new UserError(OPEN_NONCONFORMANCE_MESSAGE);
  }
  const [after] = await tx.update(lot).set({ status: args.status, updatedAt: args.now }).where(eq(lot.id, args.lotId)).returning();
  await writeAudit(tx, {
    actor: args.actor,
    action: "status",
    entityTable: "lot",
    entityId: args.lotId,
    before: { status: before.status },
    after: { status: after.status },
    reason,
  });
}

/**
 * LOT 단가 기록(생산지시 완료 때의 확정 원가). `lot.unit_cost` 를 고치는 길은 이것 하나다(입고 때의 단가는 createLot 이 적는다).
 * 원장은 건드리지 않는다. 부르는 쪽이 그 품목을 `lockItems` 로 잠근 상태여야 한다(품목 → LOT 순서).
 */
export async function setLotUnitCost(
  tx: Tx,
  args: { actor: LedgerActor; lotId: number; unitCost: string | null; reason: string; now: Date },
): Promise<void> {
  const reason = requireReason(args.reason);
  const [before] = await tx.select({ id: lot.id, unitCost: lot.unitCost }).from(lot).where(eq(lot.id, args.lotId)).for("update").limit(1);
  if (!before) throw new UserError("LOT 을 찾을 수 없습니다.");
  const unitCost = args.unitCost === null ? null : toAmount(args.unitCost);
  await tx.update(lot).set({ unitCost, updatedAt: args.now }).where(eq(lot.id, args.lotId));
  await writeAudit(tx, { actor: args.actor, action: "update", entityTable: "lot", entityId: args.lotId, before: { unitCost: before.unitCost }, after: { unitCost }, reason });
}

// ───────────────────────── BOM ─────────────────────────

export type BomInput = {
  itemId: number;
  /** 기준 수량(이 수량을 만들 때의 소요량을 줄에 적는다) */
  baseQty: string;
  note?: string | null;
  lines: { componentItemId: number; qty: string; note?: string | null }[];
};

const BOM_OWNER_TYPES = new Set(["finished", "semi"]);

/** componentIds 에서 시작해 사용 중 BOM 을 따라 내려가다 targetItemId 를 만나는가(순환) */
async function bomReaches(tx: Tx, componentIds: number[], targetItemId: number): Promise<boolean> {
  const seen = new Set<number>();
  let frontier = [...new Set(componentIds)];
  while (frontier.length > 0) {
    if (frontier.includes(targetItemId)) return true;
    for (const id of frontier) seen.add(id);
    const next = await tx
      .select({ componentItemId: bomLine.componentItemId })
      .from(bomLine)
      .innerJoin(bom, eq(bomLine.bomId, bom.id))
      .where(and(inArray(bom.itemId, frontier), eq(bom.isActive, true)));
    frontier = [...new Set(next.map((r) => r.componentItemId))].filter((id) => !seen.has(id));
  }
  return false;
}

/**
 * BOM 등록·수정. 고칠 때마다 새 버전을 만들고(version_no + 1) 그 버전을 사용 중으로 바꾼다. 지난 버전은 지우지 않는다.
 * 완제품·반제품만 BOM 을 가진다. 자기 자신이나 자기를 재료로 쓰는 품목을 자재로 넣을 수 없다.
 */
export async function saveBom(tx: Tx, args: { actor: Actor; input: BomInput; now: Date }): Promise<{ bomId: number; versionNo: number }> {
  const { actor, input, now } = args;
  const [owner] = await tx.select({ id: item.id, name: item.name, itemType: item.itemType }).from(item).where(eq(item.id, input.itemId)).for("update").limit(1);
  if (!owner) throw new UserError("품목을 찾을 수 없습니다.");
  if (!BOM_OWNER_TYPES.has(owner.itemType)) throw new UserError("완제품·반제품만 BOM 을 등록할 수 있습니다.");
  const baseQty = parseDecimal(input.baseQty);
  if (baseQty === null || baseQty.lte(0)) throw new UserError("기준 수량은 0 보다 큰 숫자로 입력해 주세요.");
  if (input.lines.length === 0) throw new UserError("자재를 한 줄 이상 넣어 주세요.");

  const componentIds = input.lines.map((l) => l.componentItemId);
  if (new Set(componentIds).size !== componentIds.length) throw new UserError("같은 자재가 두 번 들어 있습니다.");
  if (componentIds.includes(input.itemId)) throw new UserError("자기 자신을 자재로 넣을 수 없습니다.");
  const components = await tx.select({ id: item.id, name: item.name }).from(item).where(inArray(item.id, componentIds));
  if (components.length !== componentIds.length) throw new UserError("자재 품목을 찾을 수 없습니다.");
  const lines = input.lines.map((line, index) => {
    const qty = parseDecimal(line.qty);
    const name = components.find((c) => c.id === line.componentItemId)!.name;
    if (qty === null || qty.lte(0)) throw new UserError(`${name}: 소요량은 0 보다 큰 숫자로 입력해 주세요.`);
    if (!qty.round(3, 0).eq(qty)) throw new UserError(`${name}: 소요량은 소수 셋째 자리까지 입력할 수 있습니다.`);
    return { componentItemId: line.componentItemId, qty: toQty(qty), sortOrder: index + 1, note: line.note?.trim() || null };
  });
  if (await bomReaches(tx, componentIds, input.itemId)) throw new UserError("자재 중에 이 품목을 재료로 쓰는 품목이 있습니다(순환).");

  const versions = await tx.select().from(bom).where(eq(bom.itemId, input.itemId)).orderBy(desc(bom.versionNo));
  const active = versions.find((v) => v.isActive) ?? null;
  let before: unknown = null;
  if (active) {
    const activeLines = await tx
      .select({ componentItemId: bomLine.componentItemId, qty: bomLine.qty, note: bomLine.note })
      .from(bomLine)
      .where(eq(bomLine.bomId, active.id))
      .orderBy(asc(bomLine.sortOrder), asc(bomLine.id));
    const unchanged =
      dec(active.baseQty).eq(baseQty) &&
      (active.note ?? null) === (input.note?.trim() || null) &&
      activeLines.length === lines.length &&
      activeLines.every((l, i) => l.componentItemId === lines[i].componentItemId && l.qty === lines[i].qty && (l.note ?? null) === lines[i].note);
    if (unchanged) throw new UserError("바뀐 내용이 없습니다.");
    before = { versionNo: active.versionNo, baseQty: active.baseQty, lines: activeLines };
    // 품목당 사용 중 버전은 하나다(부분 유니크). 새 버전을 넣기 전에 먼저 내린다.
    await tx.update(bom).set({ isActive: false, updatedAt: now }).where(eq(bom.id, active.id));
  }
  const versionNo = (versions[0]?.versionNo ?? 0) + 1;
  const [head] = await tx
    .insert(bom)
    .values({ itemId: input.itemId, versionNo, baseQty: toQty(baseQty), isActive: true, note: input.note?.trim() || null, createdAt: now, updatedAt: now })
    .returning();
  await tx.insert(bomLine).values(lines.map((l) => ({ ...l, bomId: head.id })));
  await writeAudit(tx, {
    actor,
    action: active ? "update" : "create",
    entityTable: "bom",
    entityId: head.id,
    before,
    after: { itemId: input.itemId, versionNo, baseQty: head.baseQty, lines },
  });
  return { bomId: head.id, versionNo };
}
