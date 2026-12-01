import { and, eq } from "drizzle-orm";
import { bom, bomLine, item, lot, warehouse } from "@/db/schema";
import { addDays, seoulStartOfDay } from "@/lib/clock";
import type { Tx } from "@/lib/db";
import { receiveStock, type ReceiveLine } from "@/modules/inventory/service";

/**
 * 기본 시드 — 재고(M4 갈래 구역). base.ts 의 seedInTx 가 품목·창고를 만든 뒤 같은 트랜잭션에서 부른다.
 *
 * docs/plan.md 5절의 시작 상태를 넣는다.
 *  - BOM: 제품 1 한 박스 = 원재료 A 2.0kg + 부재료 B 0.5kg + 포장재 1개
 *  - 기초재고: 제품 1 120박스(LOT 2개 80 + 40, 단가 9,500), 원재료 A 500kg(4,000), 부재료 B 200kg(1,000), 포장재 1,000개(500)
 *  - 추가: 제품 2 에 소비기한 순서와 제조일 순서가 뒤집힌 LOT 한 쌍(선입선출이 소비기한을 먼저 보는지 가려내는 용도)
 *
 * 기초재고는 원장에 직접 INSERT 하지 않고 재고 service(receiveStock → postMovement)로 넣는다.
 * 날짜는 사실처럼 보이는 고정값을 쓰지 않고 시드 기준일(startedOn)에서 며칠 전·후로 계산한다
 * (기준일이 2026-12-01 이면 제품 1 의 제조일은 11-10 과 11-20 이다).
 *
 * 멱등: BOM 은 (품목, 버전), 기초재고 LOT 은 (품목, note 의 시드 표식)으로 찾아 없을 때만 넣는다. 이미 있으면 건드리지 않는다.
 * 표식은 기준일과 무관하므로 다른 날 다시 실행해도 재고가 두 번 들어가지 않는다.
 */
export const SEED_BOMS: {
  itemCode: string;
  versionNo: number;
  baseQty: string;
  note: string;
  lines: { componentCode: string; qty: string }[];
}[] = [
  {
    itemCode: "FG-001",
    versionNo: 1,
    baseQty: "1.000",
    note: "[샘플] 제품 1 BOM",
    lines: [
      { componentCode: "RM-001", qty: "2.000" },
      { componentCode: "SM-001", qty: "0.500" },
      { componentCode: "PK-001", qty: "1.000" },
    ],
  },
];

export const SEED_OPENING_STOCK: {
  /** 멱등 표식(lot.note). 바꾸면 다음 실행 때 새 LOT 이 생긴다. */
  note: string;
  itemCode: string;
  warehouseCode: string;
  qty: string;
  /** 제조일 = 기준일 + 이 값(일). null 이면 제조일 없음 */
  manufacturedOffset: number | null;
  /** 소비기한 = 기준일 + 이 값(일). 생략하면 제조일 + 품목의 소비기한 기준일수 */
  expiresOffset?: number;
  unitCost: string | null;
}[] = [
  { note: "[샘플] 기초재고 제품 1 (1)", itemCode: "FG-001", warehouseCode: "WH-F", qty: "80", manufacturedOffset: -21, unitCost: "9500" },
  { note: "[샘플] 기초재고 제품 1 (2)", itemCode: "FG-001", warehouseCode: "WH-F", qty: "40", manufacturedOffset: -11, unitCost: "9500" },
  { note: "[샘플] 기초재고 원재료 A", itemCode: "RM-001", warehouseCode: "WH-C", qty: "500", manufacturedOffset: -10, unitCost: "4000" },
  { note: "[샘플] 기초재고 부재료 B", itemCode: "SM-001", warehouseCode: "WH-A", qty: "200", manufacturedOffset: -10, unitCost: "1000" },
  { note: "[샘플] 기초재고 포장재", itemCode: "PK-001", warehouseCode: "WH-A", qty: "1000", manufacturedOffset: null, unitCost: "500" },
  // 뒤집힌 쌍: (1)은 먼저 만들었지만 소비기한이 더 늦고, (2)는 나중에 만들었지만 소비기한이 더 이르다 → 선입선출은 (2) 먼저.
  { note: "[샘플] 기초재고 제품 2 (1) 제조 빠름·기한 늦음", itemCode: "FG-002", warehouseCode: "WH-C", qty: "10", manufacturedOffset: -10, expiresOffset: 40, unitCost: null },
  { note: "[샘플] 기초재고 제품 2 (2) 제조 늦음·기한 빠름", itemCode: "FG-002", warehouseCode: "WH-C", qty: "10", manufacturedOffset: -5, expiresOffset: 20, unitCost: null },
];

export async function seedInventory(tx: Tx, options: { startedOn: string }): Promise<void> {
  const items = await tx.select({ id: item.id, code: item.code }).from(item);
  const itemIds = new Map(items.map((i) => [i.code, i.id]));
  const itemId = (code: string): number => {
    const id = itemIds.get(code);
    if (id === undefined) throw new Error(`시드 품목이 없습니다: ${code}`);
    return id;
  };

  for (const b of SEED_BOMS) {
    const existing = await tx
      .select({ id: bom.id })
      .from(bom)
      .where(and(eq(bom.itemId, itemId(b.itemCode)), eq(bom.versionNo, b.versionNo)))
      .limit(1);
    if (existing.length > 0) continue;
    const [head] = await tx
      .insert(bom)
      .values({ itemId: itemId(b.itemCode), versionNo: b.versionNo, baseQty: b.baseQty, note: b.note })
      .returning({ id: bom.id });
    await tx.insert(bomLine).values(
      b.lines.map((line, index) => ({ bomId: head.id, componentItemId: itemId(line.componentCode), qty: line.qty, sortOrder: index + 1 })),
    );
  }

  const warehouses = await tx.select({ id: warehouse.id, code: warehouse.code }).from(warehouse);
  const warehouseIds = new Map(warehouses.map((w) => [w.code, w.id]));
  const missing: ReceiveLine[] = [];
  for (const s of SEED_OPENING_STOCK) {
    const existing = await tx
      .select({ id: lot.id })
      .from(lot)
      .where(and(eq(lot.itemId, itemId(s.itemCode)), eq(lot.note, s.note)))
      .limit(1);
    if (existing.length > 0) continue;
    const warehouseId = warehouseIds.get(s.warehouseCode);
    if (warehouseId === undefined) throw new Error(`시드 창고가 없습니다: ${s.warehouseCode}`);
    missing.push({
      itemId: itemId(s.itemCode),
      warehouseId,
      qty: s.qty,
      manufacturedOn: s.manufacturedOffset === null ? null : addDays(options.startedOn, s.manufacturedOffset),
      expiresOn: s.expiresOffset === undefined ? undefined : addDays(options.startedOn, s.expiresOffset),
      unitCost: s.unitCost,
      note: s.note,
    });
  }
  if (missing.length > 0) {
    await receiveStock(tx, { actor: null, kind: "opening", lines: missing, today: options.startedOn, now: seoulStartOfDay(options.startedOn) });
  }
}
