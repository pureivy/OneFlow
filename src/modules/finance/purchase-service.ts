import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { auditLog, item, partner, purchaseOrder, purchaseOrderLine, purchaseReceipt } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { isDateString } from "@/lib/dates";
import type { DbOrTx, Tx } from "@/lib/db";
import { dec, formatQty, parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { nextDocNo } from "@/lib/docno";
import { UserError } from "@/lib/errors";
import { MAX_PURCHASE_ORDER_LINES } from "./labels";

/**
 * 구매발주(M10)의 쓰기 로직: 등록·수정·취소·종결, 그리고 구매 입고(`inventory/operations.ts` 의 receivePurchase)가 부르는 연결 검사.
 *
 * 잠금 순서(바꾸지 않는다): **구매발주(purchase_order, id 오름차순) → 품목(lockItems) → 그 밖의 행.**
 * 수정·취소·종결과 입고가 모두 발주 행을 먼저 `FOR UPDATE` 로 잠그므로, "입고 수량 누계"를 보고 판단하는 문장
 * (감량 하한, 줄 취소, 초과 입고, 자동 종결)은 서로 엇갈리지 않는다. 입고 수량·잔량은 저장하지 않고 purchase_receipt 에서 합산한다.
 *
 * 단가(부가세 제외 원화)는 금액 권한자(`canSetPrice` = can(user, "view_amount"))만 넣고 바꾼다. 권한이 없는 사람이 저장하면
 * 새 줄의 단가는 비고, 기존 줄의 단가는 그대로 남는다(읽지 못하는 값을 지우지 않는다).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

export type PurchaseOrderLineInput = { id?: number; itemId: number; qty: string; unitPrice?: string | null; isCancelled?: boolean; note?: string | null };
export type PurchaseOrderCreateInput = { partnerId: number; orderedOn: string; expectedOn?: string | null; note?: string | null; lines: PurchaseOrderLineInput[] };
export type PurchaseOrderUpdateInput = { id: number; version: number; expectedOn?: string | null; note?: string | null; lines: PurchaseOrderLineInput[] };

export { MAX_PURCHASE_ORDER_LINES };

/** 시계가 멈춘 환경(E2E)에서도 저장할 때마다 버전(updated_at)이 커지게 한다. */
function nextRowVersion(previous: Date, now: Date): Date {
  return now.getTime() > previous.getTime() ? now : new Date(previous.getTime() + 1);
}

function requireReason(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (text === "") throw new UserError("사유를 입력해 주세요.");
  return text;
}

function checkQty(value: string, label: string) {
  const qty = parseDecimal(value);
  if (qty === null || qty.lte(0)) throw new UserError(`${label}: 수량은 0 보다 큰 숫자로 입력해 주세요.`);
  if (!qty.round(3, 0).eq(qty)) throw new UserError(`${label}: 수량은 소수 셋째 자리까지 입력할 수 있습니다.`);
  return qty;
}

function checkPrice(value: string | null | undefined, label: string): string | null {
  if (value === null || value === undefined || value.trim() === "") return null;
  const price = parseDecimal(value);
  if (price === null || price.lt(0)) throw new UserError(`${label}: 단가는 0 이상의 숫자로 입력해 주세요.`);
  if (!price.round(2, 0).eq(price)) throw new UserError(`${label}: 단가는 소수 둘째 자리까지 입력할 수 있습니다.`);
  return toAmount(price);
}

async function lockOrder(tx: Tx, id: number) {
  const [row] = await tx.select().from(purchaseOrder).where(eq(purchaseOrder.id, id)).for("update").limit(1);
  if (!row) throw new UserError("구매발주를 찾을 수 없습니다.");
  return row;
}

/** 발주 줄별 입고 수량 누계. 발주 행 잠금 뒤에 부른다. */
export async function receivedByLine(db: DbOrTx, lineIds: readonly number[]): Promise<Map<number, string>> {
  if (lineIds.length === 0) return new Map();
  const rows = await db
    .select({ lineId: purchaseReceipt.purchaseOrderLineId, qty: sql<string>`sum(${purchaseReceipt.qty})::text` })
    .from(purchaseReceipt)
    // 취소된 입고(2026-12-04)는 누계에 넣지 않는다
    .where(and(inArray(purchaseReceipt.purchaseOrderLineId, [...lineIds]), isNull(purchaseReceipt.cancelledAt)))
    .groupBy(purchaseReceipt.purchaseOrderLineId);
  return new Map(rows.map((r) => [r.lineId!, toQty(r.qty)]));
}

async function activeItems(tx: Tx, itemIds: readonly number[]) {
  const rows = itemIds.length > 0 ? await tx.select({ id: item.id, name: item.name, isActive: item.isActive }).from(item).where(inArray(item.id, [...new Set(itemIds)])) : [];
  return new Map(rows.map((r) => [r.id, r]));
}

/** 구매발주 등록(초안 없이 바로 진행 중). 문서번호 PO-YYMM-0001. */
export async function createPurchaseOrder(
  tx: Tx,
  args: { actor: Actor; input: PurchaseOrderCreateInput; canSetPrice: boolean; today: string; now: Date },
): Promise<{ id: number; poNo: string }> {
  const { actor, input, now } = args;
  if (input.lines.length === 0) throw new UserError("품목을 한 줄 이상 넣어 주세요.");
  if (input.lines.length > MAX_PURCHASE_ORDER_LINES) throw new UserError(`한 구매발주에 ${MAX_PURCHASE_ORDER_LINES}줄까지 넣을 수 있습니다.`);
  if (!isDateString(input.orderedOn)) throw new UserError("발주일 형식이 맞지 않습니다.");
  const expectedOn = input.expectedOn || null;
  if (expectedOn !== null && !isDateString(expectedOn)) throw new UserError("입고 예정일 형식이 맞지 않습니다.");
  if (expectedOn !== null && expectedOn < input.orderedOn) throw new UserError("입고 예정일은 발주일보다 빠를 수 없습니다.");
  const [supplier] = await tx.select({ id: partner.id, name: partner.name, isSupplier: partner.isSupplier, isActive: partner.isActive }).from(partner).where(eq(partner.id, input.partnerId)).limit(1);
  if (!supplier) throw new UserError("공급처를 찾을 수 없습니다.");
  if (!supplier.isSupplier) throw new UserError(`${supplier.name} 은(는) 매입처로 등록된 거래처가 아닙니다.`);
  if (!supplier.isActive) throw new UserError(`${supplier.name} 은(는) 사용 중지된 거래처입니다.`);
  const items = await activeItems(tx, input.lines.map((l) => l.itemId));
  const lines = input.lines.map((l, index) => {
    const row = items.get(l.itemId);
    if (!row) throw new UserError(`${index + 1}번째 줄: 품목을 찾을 수 없습니다.`);
    if (!row.isActive) throw new UserError(`${row.name} 은(는) 사용 중지된 품목입니다.`);
    return { lineNo: index + 1, itemId: l.itemId, qty: toQty(checkQty(l.qty, row.name)), unitPrice: args.canSetPrice ? checkPrice(l.unitPrice, row.name) : null, note: l.note?.trim() || null };
  });

  const poNo = await nextDocNo(tx, "PO", args.today);
  const [created] = await tx
    .insert(purchaseOrder)
    .values({ poNo, partnerId: supplier.id, orderedOn: input.orderedOn, expectedOn, note: input.note?.trim() || null, createdBy: actor.id, createdAt: now, updatedAt: now })
    .returning();
  await tx.insert(purchaseOrderLine).values(lines.map((l) => ({ ...l, purchaseOrderId: created.id, createdAt: now, updatedAt: now })));
  await writeAudit(tx, { actor, action: "create", entityTable: "purchase_order", entityId: created.id, after: { ...created, lines } });
  return { id: created.id, poNo };
}

/**
 * 구매발주 수정(진행 중인 발주만). 공급처·발주일·줄의 품목은 바꾸지 않는다(틀렸으면 취소하고 다시 등록한다).
 * - 줄 수량은 그 줄의 입고 수량 누계보다 작게 줄일 수 없고, 입고가 걸린 줄은 취소할 수 없다.
 * - 화면이 연 시점의 버전(`updated_at` epoch ms)과 다르면 거부한다.
 * - 저장 뒤 모든 줄이 다 들어와 있으면 자동 종결된다.
 */
export async function updatePurchaseOrder(
  tx: Tx,
  args: { actor: Actor; input: PurchaseOrderUpdateInput; canSetPrice: boolean; now: Date },
): Promise<{ id: number; status: "open" | "closed" }> {
  const { actor, input, now } = args;
  const head = await lockOrder(tx, input.id);
  if (head.status !== "open") throw new UserError(head.status === "cancelled" ? "취소된 구매발주는 고칠 수 없습니다." : "종결된 구매발주는 고칠 수 없습니다.");
  if (head.updatedAt.getTime() !== input.version) throw new UserError("그 사이 다른 사람이 이 구매발주를 바꿨습니다. 화면을 새로 고친 뒤 다시 해 주세요.");
  const expectedOn = input.expectedOn || null;
  if (expectedOn !== null && !isDateString(expectedOn)) throw new UserError("입고 예정일 형식이 맞지 않습니다.");
  if (expectedOn !== null && expectedOn < head.orderedOn) throw new UserError("입고 예정일은 발주일보다 빠를 수 없습니다.");

  const existing = await tx.select().from(purchaseOrderLine).where(eq(purchaseOrderLine.purchaseOrderId, head.id)).orderBy(asc(purchaseOrderLine.lineNo));
  const received = await receivedByLine(tx, existing.map((l) => l.id));
  const items = await activeItems(tx, [...existing.map((l) => l.itemId), ...input.lines.map((l) => l.itemId)]);
  const newLines = input.lines.filter((l) => l.id === undefined);
  if (existing.length + newLines.length > MAX_PURCHASE_ORDER_LINES) throw new UserError(`한 구매발주에 ${MAX_PURCHASE_ORDER_LINES}줄까지 넣을 수 있습니다.`);

  const after: { id: number | null; lineNo: number; itemId: number; qty: string; unitPrice: string | null; isCancelled: boolean; note: string | null }[] = [];
  for (const line of existing) {
    const next = input.lines.find((l) => l.id === line.id);
    const name = items.get(line.itemId)?.name ?? `${line.lineNo}번째 줄`;
    if (!next) {
      after.push({ id: line.id, lineNo: line.lineNo, itemId: line.itemId, qty: line.qty, unitPrice: line.unitPrice, isCancelled: line.isCancelled, note: line.note });
      continue;
    }
    if (next.itemId !== line.itemId) throw new UserError(`${name}: 줄의 품목은 바꿀 수 없습니다. 줄을 취소하고 새 줄을 넣어 주세요.`);
    const got = dec(received.get(line.id) ?? "0");
    const isCancelled = next.isCancelled ?? false;
    if (isCancelled && got.gt(0)) throw new UserError(`${name}: 이미 ${formatQty(got)} 입고된 줄은 취소할 수 없습니다.`);
    const qty = checkQty(next.qty, name);
    if (qty.lt(got)) throw new UserError(`${name}: 이미 ${formatQty(got)} 입고돼 그보다 적게 줄일 수 없습니다.`);
    after.push({ id: line.id, lineNo: line.lineNo, itemId: line.itemId, qty: toQty(qty), unitPrice: args.canSetPrice ? checkPrice(next.unitPrice, name) : line.unitPrice, isCancelled, note: next.note?.trim() || null });
  }
  let lineNo = existing.reduce((max, l) => Math.max(max, l.lineNo), 0);
  for (const next of newLines) {
    const row = items.get(next.itemId);
    if (!row) throw new UserError("품목을 찾을 수 없습니다.");
    if (!row.isActive) throw new UserError(`${row.name} 은(는) 사용 중지된 품목입니다.`);
    if (next.isCancelled) continue;
    lineNo += 1;
    after.push({ id: null, lineNo, itemId: next.itemId, qty: toQty(checkQty(next.qty, row.name)), unitPrice: args.canSetPrice ? checkPrice(next.unitPrice, row.name) : null, isCancelled: false, note: next.note?.trim() || null });
  }
  if (!after.some((l) => !l.isCancelled)) throw new UserError("모든 줄을 취소할 수는 없습니다. 구매발주 자체를 취소해 주세요.");

  for (const l of after) {
    if (l.id === null) await tx.insert(purchaseOrderLine).values({ purchaseOrderId: head.id, lineNo: l.lineNo, itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, note: l.note, createdAt: now, updatedAt: now });
    else await tx.update(purchaseOrderLine).set({ qty: l.qty, unitPrice: l.unitPrice, isCancelled: l.isCancelled, note: l.note, updatedAt: now }).where(eq(purchaseOrderLine.id, l.id));
  }
  const note = input.note?.trim() || null;
  await tx.update(purchaseOrder).set({ expectedOn, note, updatedAt: nextRowVersion(head.updatedAt, now) }).where(eq(purchaseOrder.id, head.id));
  await writeAudit(tx, {
    actor,
    action: "update",
    entityTable: "purchase_order",
    entityId: head.id,
    before: { expectedOn: head.expectedOn, note: head.note, lines: existing.map((l) => ({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, isCancelled: l.isCancelled, note: l.note })) },
    after: { expectedOn, note, lines: after },
  });
  const status = await recomputePurchaseOrderClosure(tx, { orderId: head.id, actor, now });
  return { id: head.id, status: status === "closed" ? "closed" : "open" };
}

/** 구매발주 취소(사유 필수). 입고가 한 건이라도 걸렸으면 취소할 수 없다 — 남은 수량은 "종결"로 마감한다. */
export async function cancelPurchaseOrder(tx: Tx, args: { actor: Actor; id: number; reason: string; now: Date }): Promise<void> {
  const reason = requireReason(args.reason);
  const head = await lockOrder(tx, args.id);
  if (head.status === "cancelled") throw new UserError("이미 취소된 구매발주입니다.");
  if (head.status === "closed") throw new UserError("종결된 구매발주는 취소할 수 없습니다.");
  const lines = await tx.select({ id: purchaseOrderLine.id }).from(purchaseOrderLine).where(eq(purchaseOrderLine.purchaseOrderId, head.id));
  const received = await receivedByLine(tx, lines.map((l) => l.id));
  if (received.size > 0) throw new UserError("이미 입고된 구매발주는 취소할 수 없습니다. 더 받지 않을 것이면 종결해 주세요.");
  await tx.update(purchaseOrder).set({ status: "cancelled", cancelledAt: args.now, updatedAt: nextRowVersion(head.updatedAt, args.now) }).where(eq(purchaseOrder.id, head.id));
  await writeAudit(tx, { actor: args.actor, action: "status", entityTable: "purchase_order", entityId: head.id, before: { status: head.status }, after: { status: "cancelled" }, reason });
}

/** 구매발주를 사람이 종결한다(남은 수량을 더 받지 않을 때. 사유 필수). 종결된 발주는 입고에서 고를 수 없다. */
export async function closePurchaseOrder(tx: Tx, args: { actor: Actor; id: number; reason: string; now: Date }): Promise<void> {
  const reason = requireReason(args.reason);
  const head = await lockOrder(tx, args.id);
  if (head.status === "cancelled") throw new UserError("취소된 구매발주입니다.");
  if (head.status === "closed") throw new UserError("이미 종결된 구매발주입니다.");
  await tx.update(purchaseOrder).set({ status: "closed", closedAt: args.now, updatedAt: nextRowVersion(head.updatedAt, args.now) }).where(eq(purchaseOrder.id, head.id));
  await writeAudit(tx, { actor: args.actor, action: "status", entityTable: "purchase_order", entityId: head.id, before: { status: head.status }, after: { status: "closed", manual: true }, reason });
}

/**
 * 자동 종결 판정: 진행 중인 발주의 취소되지 않은 모든 줄이 발주 수량만큼 들어왔으면 종결한다.
 * 입고(receivePurchase)와 수정(updatePurchaseOrder) 뒤에 부른다. **부르기 전에 발주 행을 잠가 둔다.**
 */
export async function recomputePurchaseOrderClosure(tx: Tx, args: { orderId: number; actor: Actor; now: Date }): Promise<"open" | "closed" | "cancelled"> {
  const [head] = await tx.select().from(purchaseOrder).where(eq(purchaseOrder.id, args.orderId)).limit(1);
  if (!head) throw new Error(`구매발주 ${args.orderId} 를 찾을 수 없습니다.`);
  if (head.status !== "open") return head.status;
  const lines = (await tx.select({ id: purchaseOrderLine.id, qty: purchaseOrderLine.qty, isCancelled: purchaseOrderLine.isCancelled }).from(purchaseOrderLine).where(eq(purchaseOrderLine.purchaseOrderId, head.id))).filter((l) => !l.isCancelled);
  const received = await receivedByLine(tx, lines.map((l) => l.id));
  if (lines.length === 0 || lines.some((l) => dec(received.get(l.id) ?? "0").lt(l.qty))) return "open";
  await tx.update(purchaseOrder).set({ status: "closed", closedAt: args.now, updatedAt: nextRowVersion(head.updatedAt, args.now) }).where(eq(purchaseOrder.id, head.id));
  await writeAudit(tx, { actor: args.actor, action: "status", entityTable: "purchase_order", entityId: head.id, before: { status: "open" }, after: { status: "closed", manual: false }, reason: "전량 입고" });
  return "closed";
}

/**
 * 입고 취소(2026-12-04) 뒤: 전량 입고로 **자동 종결**된 발주의 입고 누계가 발주 수량 아래로 내려가면 다시 진행 중으로 연다(맞는 수량으로 다시 입고할 수 있게).
 * 사람이 종결한 발주(감사 기록 after.manual = true)와 취소된 발주는 그대로 둔다. 발주 행 잠금 뒤에 부른다.
 */
export async function reopenAutoClosedPurchaseOrder(tx: Tx, args: { orderId: number; actor: Actor; reason: string; now: Date }): Promise<boolean> {
  const [head] = await tx.select().from(purchaseOrder).where(eq(purchaseOrder.id, args.orderId)).limit(1);
  if (!head || head.status !== "closed") return false;
  const [last] = await tx
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityTable, "purchase_order"), eq(auditLog.entityId, String(head.id)), eq(auditLog.action, "status")))
    .orderBy(desc(auditLog.id))
    .limit(1);
  if ((last?.after as { manual?: unknown } | null)?.manual !== false) return false;
  const lines = (await tx.select({ id: purchaseOrderLine.id, qty: purchaseOrderLine.qty, isCancelled: purchaseOrderLine.isCancelled }).from(purchaseOrderLine).where(eq(purchaseOrderLine.purchaseOrderId, head.id))).filter((l) => !l.isCancelled);
  const received = await receivedByLine(tx, lines.map((l) => l.id));
  if (!lines.some((l) => dec(received.get(l.id) ?? "0").lt(l.qty))) return false;
  await tx.update(purchaseOrder).set({ status: "open", closedAt: null, updatedAt: nextRowVersion(head.updatedAt, args.now) }).where(eq(purchaseOrder.id, head.id));
  await writeAudit(tx, { actor: args.actor, action: "status", entityTable: "purchase_order", entityId: head.id, before: { status: "closed" }, after: { status: "open", manual: false }, reason: args.reason });
  return true;
}

// ───────────────────────── 구매 입고와의 연결(receivePurchase 가 부른다) ─────────────────────────

/** 입고 1단계: 발주 줄이 걸린 구매발주를 id 오름차순으로 잠근다. **품목 잠금(lockItems)보다 먼저** 부른다. */
export async function lockPurchaseOrdersForLines(tx: Tx, lineIds: readonly number[]): Promise<void> {
  if (lineIds.length === 0) return;
  const peek = await tx.select({ orderId: purchaseOrderLine.purchaseOrderId }).from(purchaseOrderLine).where(inArray(purchaseOrderLine.id, [...new Set(lineIds)]));
  const orderIds = [...new Set(peek.map((p) => p.orderId))].sort((a, b) => a - b);
  for (const id of orderIds) await lockOrder(tx, id);
}

export type ReceiptOrderLink = { purchaseOrderId: number; poNo: string; unitPrice: string | null };

/**
 * 입고 2단계(발주·품목 잠금 뒤): 입고 줄이 가리키는 발주 줄을 검증하고 줄별 단가를 돌려준다.
 * - 진행 중인 발주의 취소되지 않은 줄이어야 하고, 공급처와 품목이 같아야 한다.
 * - **초과 입고는 받지 않는다**: 그 줄의 입고 누계 + 이번 수량(같은 요청 안의 다른 줄 포함) ≤ 발주 수량.
 *   더 들어왔으면 발주 수량을 먼저 고치거나, 넘는 만큼은 발주 연결 없이 입고한다.
 */
export async function checkReceiptAgainstOrders(
  tx: Tx,
  args: { partnerId: number; lines: readonly { purchaseOrderLineId: number; itemId: number; qty: string }[] },
): Promise<Map<number, ReceiptOrderLink>> {
  const lineIds = [...new Set(args.lines.map((l) => l.purchaseOrderLineId))];
  if (lineIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: purchaseOrderLine.id, itemId: purchaseOrderLine.itemId, qty: purchaseOrderLine.qty, unitPrice: purchaseOrderLine.unitPrice, isCancelled: purchaseOrderLine.isCancelled, lineNo: purchaseOrderLine.lineNo, orderId: purchaseOrder.id, poNo: purchaseOrder.poNo, status: purchaseOrder.status, partnerId: purchaseOrder.partnerId })
    .from(purchaseOrderLine)
    .innerJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
    .where(inArray(purchaseOrderLine.id, lineIds));
  const received = await receivedByLine(tx, lineIds);
  const out = new Map<number, ReceiptOrderLink>();
  for (const id of lineIds) {
    const row = rows.find((r) => r.id === id);
    if (!row) throw new UserError("구매발주 줄을 찾을 수 없습니다.");
    const label = `${row.poNo} ${row.lineNo}번째 줄`;
    if (row.status !== "open") throw new UserError(`${label}: ${row.status === "cancelled" ? "취소된" : "종결된"} 구매발주입니다.`);
    if (row.isCancelled) throw new UserError(`${label}: 취소된 줄입니다.`);
    if (row.partnerId !== args.partnerId) throw new UserError(`${label}: 이 구매발주의 공급처가 아닙니다.`);
    const mine = args.lines.filter((l) => l.purchaseOrderLineId === id);
    if (mine.some((l) => l.itemId !== row.itemId)) throw new UserError(`${label}: 발주한 품목과 입고 품목이 다릅니다.`);
    const got = dec(received.get(id) ?? "0");
    const incoming = mine.reduce((s, l) => s.plus(l.qty), dec(0));
    if (got.plus(incoming).gt(row.qty)) {
      const remaining = dec(row.qty).minus(got);
      throw new UserError(`${label}: 남은 수량 ${formatQty(remaining.lt(0) ? 0 : remaining)} 보다 많이 입고할 수 없습니다(발주 ${formatQty(row.qty)}, 이미 입고 ${formatQty(got)}).`);
    }
    out.set(id, { purchaseOrderId: row.orderId, poNo: row.poNo, unitPrice: row.unitPrice });
  }
  return out;
}
