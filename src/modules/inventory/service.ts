import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { item, itemBarcode, warehouse } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import type { ItemInput, WarehouseInput } from "./validators";

/** 품목·창고 마스터의 쓰기 로직. 삭제는 없고 사용 중지로 남긴다. */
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
