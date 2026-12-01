import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import { lot } from "./inventory";
import { amount, appUser, employee, item, partner, qty, timestamps, warehouse } from "./master";

/**
 * 재무(M10) 스키마 중 M8 에 필요한 구매 입고만 먼저 둔다.
 * 나머지(sales_invoice, purchase_order, purchase_order_line, purchase_invoice, payment, period_cost_input)와
 * purchase_receipt.purchase_order_line_id 컬럼은 M10 스키마 차선에서 더한다.
 */

/**
 * 구매 입고(줄 단위: 품목 1개·LOT 1개·창고 1개). 원장의 구매 입고(purchase_receipt)는 이 행의 id 를 ref_id 로 쓴다.
 * - receipt_no: 문서번호 RC-YYMM-0001. 한 번에 여러 품목을 받으면 같은 번호를 여러 행이 함께 쓴다(유니크 아님).
 * - lot_id: 이 입고로 만든 LOT. `receiveStock` 은 원천 문서 줄(이 행의 id)을 먼저 받고 LOT 을 만들기 때문에,
 *   같은 트랜잭션에서 "행 INSERT(lot_id 비움) → receiveStock(ref = 이 행) → lot_id 채움" 순서로 쓴다(DB 는 강제하지 않는다. service 가 채운다).
 * - unit_price: 입고 단가(원화). view_amount 권한자만 넣고 본다. 권한 없는 사람이 등록하면 비워 두고 나중에 채운다.
 * - acting_employee_id: 패드에서 PIN 으로 확인된 작업자.
 */
export const purchaseReceipt = pgTable(
  "purchase_receipt",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    receiptNo: text("receipt_no").notNull(),
    /** 공급처 */
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    lotId: integer("lot_id"),
    warehouseId: integer("warehouse_id")
      .notNull()
      .references(() => warehouse.id),
    qty: qty("qty").notNull(),
    unitPrice: amount("unit_price"),
    /** 공급처가 붙인 LOT 번호(선택) */
    supplierLotNo: text("supplier_lot_no"),
    /** 입고일 */
    receivedOn: date("received_on", { mode: "string" }).notNull(),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    actingEmployeeId: integer("acting_employee_id").references(() => employee.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "purchase_receipt_lot_item_fk", columns: [t.lotId, t.itemId], foreignColumns: [lot.id, lot.itemId] }),
    check("purchase_receipt_qty_check", sql`${t.qty} > 0`),
    check("purchase_receipt_unit_price_check", sql`${t.unitPrice} is null or ${t.unitPrice} >= 0`),
    index("purchase_receipt_no_idx").on(t.receiptNo),
    index("purchase_receipt_partner_idx").on(t.partnerId, t.receivedOn),
    index("purchase_receipt_item_idx").on(t.itemId),
    index("purchase_receipt_lot_idx").on(t.lotId),
  ],
);
