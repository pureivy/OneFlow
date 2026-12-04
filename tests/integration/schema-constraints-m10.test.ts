import { sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { PAYMENT_DIRECTIONS, PURCHASE_ORDER_STATUSES, SALES_INVOICE_KINDS } from "@/db/schema";
import { resetData, testDb } from "../helpers/db";

/**
 * M10·M11 스키마(finance.ts: sales_invoice · purchase_order(_line) · purchase_receipt.purchase_order_line_id ·
 * purchase_invoice · payment · period_cost_input)의 DB 제약. 마이그레이션 0009.
 * service 가 실수해도 DB 가 막아야 하는 것만 본다. 금액 계산·잔액·손익은 M10·M11 의 service 통합 테스트가 맡는다.
 */
async function run(query: SQL): Promise<void> {
  await testDb().execute(query);
}

async function rejects(query: SQL, pattern: RegExp): Promise<void> {
  let caught: unknown = null;
  try {
    await testDb().execute(query);
  } catch (error) {
    caught = error;
  }
  expect(caught, "DB 가 거부해야 한다").not.toBeNull();
  const messages = [caught, (caught as { cause?: unknown }).cause].map((e) => (e instanceof Error ? e.message : String(e ?? ""))).join("\n");
  expect(messages).toMatch(pattern);
}

/**
 * 계정 1·거래처 2(매출처 1, 공급처 2)·품목 2(완제품 1, 원재료 2)·창고 1·LOT 2(품목 1 → id 1, 품목 2 → id 2)
 * ·발주 1(품목 1 × 300)·확정 출고 2(id 1·2, 둘 다 발주 1)·교환 출고 없음·반품 1(출고 1). id 는 모두 1부터.
 */
async function seedMasters(): Promise<void> {
  await run(sql`insert into app_user (login_id, password_hash, role) values ('U1', 'h', 'ceo')`);
  await run(sql`insert into partner (code, name, is_customer, is_supplier) values ('C1', 'c', true, false), ('V1', 'v', false, true)`);
  await run(sql`insert into item (code, name, item_type, unit) values ('FG1', 'fg1', 'finished', '박스'), ('RM', 'rm', 'raw', 'kg')`);
  await run(sql`insert into warehouse (code, name, storage_condition) values ('W1', 'w', 'ambient')`);
  await run(
    sql`insert into lot (item_id, lot_no, manufactured_on, status, origin) values
          (1, 'L-1', '2026-11-10', 'released', 'opening'), (2, 'L-1', null, 'released', 'purchase')`,
  );
  await run(sql`insert into sales_order (order_no, partner_id, ordered_on, due_on) values ('SO-2612-0001', 1, '2026-12-01', '2026-12-08')`);
  await run(sql`insert into sales_order_line (sales_order_id, line_no, item_id, qty, unit_price) values (1, 1, 1, 300, 30000)`);
  await run(
    sql`insert into shipment (shipment_no, partner_id, sales_order_id, planned_on, status, confirmed_at) values
          ('SH-2612-0001', 1, 1, '2026-12-05', 'confirmed', now()), ('SH-2612-0002', 1, 1, '2026-12-09', 'confirmed', now())`,
  );
  await run(sql`insert into sales_return (return_no, shipment_id, reason) values ('RT-2612-0001', 1, '파손')`);
}

const LINES = sql`'[{"itemId":1,"qty":"200.000","supplyAmount":"6000000.00","costAmount":"1940000.00","uncostedQty":"0.000"}]'::jsonb`;

beforeEach(async () => {
  await resetData();
  await seedMasters();
});

describe("enum 값 목록", () => {
  it("스키마 파일의 as const 배열이 CHECK 와 같은 값을 내보낸다", () => {
    expect([...SALES_INVOICE_KINDS]).toEqual(["sale", "return", "cancel"]);
    expect([...PURCHASE_ORDER_STATUSES]).toEqual(["open", "closed", "cancelled"]);
    expect([...PAYMENT_DIRECTIONS]).toEqual(["in", "out"]);
  });
});

describe("sales_invoice", () => {
  const base = sql`insert into sales_invoice (invoice_no, partner_id, recognized_on, supply_amount, vat_amount, total_amount, supply_amount_krw, vat_amount_krw, total_amount_krw, cost_amount, lines`;

  it("기본값(sale·KRW·환율 1·원가 0·미확정 없음), 번호 유니크, 출고당 매출 1건", async () => {
    await run(sql`${base}, shipment_id) values ('SI-2612-0001', 1, '2026-12-05', 6000000, 600000, 6600000, 6000000, 600000, 6600000, 1940000, ${LINES}, 1)`);
    const rows = await testDb().execute(
      sql`select kind, currency, exchange_rate::text as rate, cost_amount::text as cost, has_uncosted, jsonb_array_length(lines) as n from sales_invoice`,
    );
    expect(rows.rows).toEqual([{ kind: "sale", currency: "KRW", rate: "1.000000", cost: "1940000.00", has_uncosted: false, n: 1 }]);

    await rejects(sql`${base}, shipment_id) values ('SI-2612-0001', 1, '2026-12-09', 0, 0, 0, 0, 0, 0, 0, '[]', 2)`, /sales_invoice_invoice_no_unique/);
    await rejects(sql`${base}, shipment_id) values ('SI-2612-0002', 1, '2026-12-05', 0, 0, 0, 0, 0, 0, 0, '[]', 1)`, /sales_invoice_shipment_uq/);
    // 금액 0 의 매출(단가 0 발주)도 된다.
    await run(sql`${base}, shipment_id) values ('SI-2612-0002', 1, '2026-12-09', 0, 0, 0, 0, 0, 0, 0, '[]', 2)`);
  });

  it("유형과 원천 문서: sale·cancel 은 출고만, return 은 반품만 가리킨다(반품당 1건)", async () => {
    const zeros = sql`0, 0, 0, 0, 0, 0, 0, '[]'`;
    await rejects(sql`${base}) values ('SI-1', 1, '2026-12-05', ${zeros})`, /sales_invoice_source_check/);
    await rejects(sql`${base}, shipment_id, sales_return_id) values ('SI-1', 1, '2026-12-05', ${zeros}, 1, 1)`, /sales_invoice_source_check/);
    await rejects(sql`${base}, kind, shipment_id) values ('SI-1', 1, '2026-12-05', ${zeros}, 'return', 1)`, /sales_invoice_source_check/);
    await rejects(sql`${base}, kind, sales_return_id) values ('SI-1', 1, '2026-12-05', ${zeros}, 'sale', 1)`, /sales_invoice_source_check/);
    await rejects(sql`${base}, kind, sales_return_id) values ('SI-1', 1, '2026-12-05', ${zeros}, 'void', 1)`, /sales_invoice_kind_check/);
    await rejects(sql`${base}, shipment_id) values ('SI-1', 1, '2026-12-05', ${zeros}, 99)`, /sales_invoice_shipment_id_shipment_id_fk/);
    await rejects(sql`${base}, shipment_id) values ('SI-1', 99, '2026-12-05', ${zeros}, 1)`, /sales_invoice_partner_id_partner_id_fk/);
    await rejects(sql`${base}, kind, sales_return_id) values ('SI-1', 1, '2026-12-05', ${zeros}, 'return', 99)`, /sales_invoice_sales_return_id_sales_return_id_fk/);

    await run(sql`${base}, kind, sales_return_id) values ('SI-1', 1, '2026-12-10', -300000, -30000, -330000, -300000, -30000, -330000, -95000, '[]', 'return', 1)`);
    await rejects(sql`${base}, kind, sales_return_id) values ('SI-2', 1, '2026-12-10', ${zeros}, 'return', 1)`, /sales_invoice_return_uq/);

    // 매출 취소(0017): 출고당 sale 1건 + cancel 1건, cancel 은 0 이하이고 반품을 가리키지 않는다
    await rejects(sql`${base}, kind, sales_return_id) values ('SI-3', 1, '2026-12-10', ${zeros}, 'cancel', 1)`, /sales_invoice_source_check/);
    await rejects(sql`${base}, kind, shipment_id) values ('SI-3', 1, '2026-12-10', 100, 10, 110, 100, 10, 110, 0, '[]', 'cancel', 1)`, /sales_invoice_sign_check/);
    await run(sql`${base}, kind, shipment_id) values ('SI-3', 1, '2026-12-05', 300000, 30000, 330000, 300000, 30000, 330000, 95000, '[]', 'sale', 1)`);
    await run(sql`${base}, kind, shipment_id) values ('SI-4', 1, '2026-12-10', -300000, -30000, -330000, -300000, -30000, -330000, -95000, '[]', 'cancel', 1)`);
    await rejects(sql`${base}, kind, shipment_id) values ('SI-5', 1, '2026-12-10', ${zeros}, 'cancel', 1)`, /sales_invoice_cancel_uq/);
    await rejects(sql`${base}, kind, shipment_id) values ('SI-5', 1, '2026-12-10', ${zeros}, 'sale', 1)`, /sales_invoice_shipment_uq/);
  });

  it("합계 = 공급가 + 부가세(문서 통화·원화 모두), 부호는 sale ≥ 0 · return ≤ 0", async () => {
    await rejects(sql`${base}, shipment_id) values ('SI-1', 1, '2026-12-05', 100, 10, 100, 100, 10, 110, 0, '[]', 1)`, /sales_invoice_total_check/);
    await rejects(sql`${base}, shipment_id) values ('SI-1', 1, '2026-12-05', 100, 10, 110, 100, 10, 100, 0, '[]', 1)`, /sales_invoice_total_check/);
    await rejects(sql`${base}, shipment_id) values ('SI-1', 1, '2026-12-05', -100, -10, -110, -100, -10, -110, 0, '[]', 1)`, /sales_invoice_sign_check/);
    await rejects(sql`${base}, shipment_id) values ('SI-1', 1, '2026-12-05', 100, 10, 110, 100, 10, 110, -1, '[]', 1)`, /sales_invoice_sign_check/);
    await rejects(
      sql`${base}, kind, sales_return_id) values ('SI-1', 1, '2026-12-05', 100, 10, 110, 100, 10, 110, 0, '[]', 'return', 1)`,
      /sales_invoice_sign_check/,
    );
    await rejects(
      sql`${base}, kind, sales_return_id) values ('SI-1', 1, '2026-12-05', -100, -10, -110, -100, -10, -110, 50, '[]', 'return', 1)`,
      /sales_invoice_sign_check/,
    );
    // 폐기 처분된 반품: 매출만 되돌리고 원가는 0.
    await run(sql`${base}, kind, sales_return_id) values ('SI-1', 1, '2026-12-05', -100, -10, -110, -100, -10, -110, 0, '[]', 'return', 1)`);
  });

  it("통화·환율: 원화는 환율 1, 외화는 환율과 원화 환산 금액을 따로 적는다. lines 는 배열", async () => {
    const zeros = sql`0, 0, 0, 0, 0, 0, 0, '[]'`;
    await rejects(sql`${base}, shipment_id, currency) values ('SI-1', 1, '2026-12-05', ${zeros}, 1, 'usd')`, /sales_invoice_currency_check/);
    await rejects(sql`${base}, shipment_id, exchange_rate) values ('SI-1', 1, '2026-12-05', ${zeros}, 1, 1350)`, /sales_invoice_exchange_rate_check/);
    await rejects(sql`${base}, shipment_id, currency, exchange_rate) values ('SI-1', 1, '2026-12-05', ${zeros}, 1, 'USD', 0)`, /sales_invoice_exchange_rate_check/);
    await rejects(sql`${base}, shipment_id) values ('SI-1', 1, '2026-12-05', 0, 0, 0, 0, 0, 0, 0, '{}', 1)`, /sales_invoice_lines_check/);
    await rejects(sql`${base}, shipment_id) values ('SI-1', 1, '2026-12-05', 0, 0, 0, 0, 0, 0, 0, null, 1)`, /lines/);
    // 해외 거래처(영세율): 1,000 USD × 1,350.5 = 1,350,500 원, 부가세 0.
    await run(
      sql`${base}, shipment_id, currency, exchange_rate, has_uncosted) values ('SI-1', 1, '2026-12-05', 1000, 0, 1000, 1350500, 0, 1350500, 0, '[]', 1, 'USD', 1350.5, true)`,
    );
    const rows = await testDb().execute(sql`select total_amount::text as t, total_amount_krw::text as k, has_uncosted from sales_invoice`);
    expect(rows.rows).toEqual([{ t: "1000.00", k: "1350500.00", has_uncosted: true }]);
  });
});

describe("purchase_order · purchase_order_line", () => {
  const head = sql`insert into purchase_order (po_no, partner_id, ordered_on`;
  const line = sql`insert into purchase_order_line (purchase_order_id, line_no, item_id, qty`;

  it("purchase_order: 번호 유니크, 기본 open, 상태·예정일 CHECK, 종결·취소 시각은 상태와 함께 움직인다", async () => {
    await run(sql`${head}, expected_on) values ('PO-2612-0001', 2, '2026-12-01', '2026-12-05')`);
    const rows = await testDb().execute(sql`select status, expected_on::text as expected_on from purchase_order`);
    expect(rows.rows).toEqual([{ status: "open", expected_on: "2026-12-05" }]);

    await rejects(sql`${head}) values ('PO-2612-0001', 2, '2026-12-01')`, /purchase_order_po_no_unique/);
    await rejects(sql`${head}, status) values ('PO-2', 2, '2026-12-01', 'draft')`, /purchase_order_status_check/);
    await rejects(sql`${head}, expected_on) values ('PO-2', 2, '2026-12-05', '2026-12-01')`, /purchase_order_expected_on_check/);
    await rejects(sql`${head}) values ('PO-2', 99, '2026-12-01')`, /purchase_order_partner_id_partner_id_fk/);
    // 예정일은 비워도 된다.
    await run(sql`${head}) values ('PO-2', 2, '2026-12-01')`);

    await rejects(sql`update purchase_order set status = 'closed' where id = 1`, /purchase_order_closed_check/);
    await rejects(sql`update purchase_order set closed_at = now() where id = 1`, /purchase_order_closed_check/);
    await rejects(sql`update purchase_order set status = 'cancelled' where id = 1`, /purchase_order_cancelled_check/);
    await run(sql`update purchase_order set status = 'closed', closed_at = now() where id = 1`);
    await run(sql`update purchase_order set status = 'open', closed_at = null where id = 1`);
    await run(sql`update purchase_order set status = 'cancelled', cancelled_at = now() where id = 1`);
  });

  it("purchase_order_line: 줄 번호 유니크, 수량은 양수, 단가는 비우거나 0 이상", async () => {
    await run(sql`${head}) values ('PO-1', 2, '2026-12-01')`);
    await run(sql`${line}, unit_price) values (1, 1, 2, 500, 4000)`);
    // 금액을 볼 수 없는 사람이 등록한 줄: 단가를 비운다.
    await run(sql`${line}) values (1, 2, 2, 100)`);
    const rows = await testDb().execute(sql`select line_no, unit_price::text as unit_price, is_cancelled from purchase_order_line order by line_no`);
    expect(rows.rows).toEqual([
      { line_no: 1, unit_price: "4000.00", is_cancelled: false },
      { line_no: 2, unit_price: null, is_cancelled: false },
    ]);
    await rejects(sql`${line}) values (1, 1, 2, 1)`, /purchase_order_line_no_uq/);
    await rejects(sql`${line}) values (1, 0, 2, 1)`, /purchase_order_line_no_check/);
    await rejects(sql`${line}) values (1, 3, 2, 0)`, /purchase_order_line_qty_check/);
    await rejects(sql`${line}, unit_price) values (1, 3, 2, 1, -1)`, /purchase_order_line_unit_price_check/);
    await rejects(sql`${line}) values (99, 1, 2, 1)`, /purchase_order_line_purchase_order_id_purchase_order_id_fk/);
    await rejects(sql`${line}) values (1, 3, 99, 1)`, /purchase_order_line_item_id_item_id_fk/);
  });

  it("purchase_receipt.purchase_order_line_id: 선택이고, 발주 줄의 품목과 입고 품목이 같아야 한다. 분할 입고는 된다", async () => {
    await run(sql`${head}) values ('PO-1', 2, '2026-12-01')`);
    await run(sql`${line}, unit_price) values (1, 1, 2, 500, 4000)`);
    const receipt = sql`insert into purchase_receipt (receipt_no, partner_id, item_id, warehouse_id, qty, received_on`;
    // 발주 없는 입고(M8 방식)는 그대로 된다.
    await run(sql`${receipt}) values ('RC-1', 2, 2, 1, 10, '2026-12-02')`);
    await run(sql`${receipt}, purchase_order_line_id) values ('RC-2', 2, 2, 1, 300, '2026-12-03', 1)`);
    await run(sql`${receipt}, purchase_order_line_id) values ('RC-3', 2, 2, 1, 200, '2026-12-04', 1)`);
    // 발주 줄은 원재료(품목 2)인데 완제품(품목 1)을 그 줄로 받을 수 없다.
    await rejects(sql`${receipt}, purchase_order_line_id) values ('RC-4', 2, 1, 1, 1, '2026-12-04', 1)`, /purchase_receipt_po_line_item_fk/);
    await rejects(sql`${receipt}, purchase_order_line_id) values ('RC-4', 2, 2, 1, 1, '2026-12-04', 99)`, /purchase_receipt_po_line_item_fk/);
    const rows = await testDb().execute(sql`select purchase_order_line_id from purchase_receipt order by id`);
    expect(rows.rows.map((r) => r.purchase_order_line_id)).toEqual([null, 1, 1]);
  });
});

describe("purchase_invoice", () => {
  it("매입 합계 = 공급가 + 부가세, 매입은 0 이상·되돌림(reversal)은 0 이하이고 원 매입당 1건", async () => {
    await run(sql`insert into purchase_receipt (receipt_no, partner_id, item_id, warehouse_id, qty, unit_price, received_on) values ('RC-1', 2, 2, 1, 500, 4000, '2026-12-09')`);
    const base = sql`insert into purchase_invoice (purchase_receipt_id, partner_id, invoiced_on, supply_amount, vat_amount, total_amount)`;
    await run(sql`${base} values (1, 2, '2026-12-09', 2000000, 200000, 2200000)`);
    // 입고당 "살아 있는 매입 1건"은 service 가 입고 행 잠금으로 지킨다(2026-12-04 — 단가 정정이 같은 입고에 새 매입을 만든다).
    // DB 는 되돌림의 모양만 본다: reversal 은 reverses_id 필수·금액 ≤ 0, purchase 는 reverses_id 없음, 원 매입당 되돌림 1건.
    const rev = sql`insert into purchase_invoice (purchase_receipt_id, partner_id, kind, reverses_id, invoiced_on, supply_amount, vat_amount, total_amount)`;
    await rejects(sql`${rev} values (1, 2, 'reversal', null, '2026-12-10', -2000000, -200000, -2200000)`, /purchase_invoice_amount_check/);
    await rejects(sql`${rev} values (1, 2, 'reversal', 1, '2026-12-10', 2000000, 200000, 2200000)`, /purchase_invoice_amount_check/);
    await rejects(sql`${rev} values (1, 2, 'purchase', 1, '2026-12-10', 0, 0, 0)`, /purchase_invoice_amount_check/);
    await rejects(sql`${rev} values (1, 2, 'void', 1, '2026-12-10', 0, 0, 0)`, /purchase_invoice_(kind|amount)_check/);
    await run(sql`${rev} values (1, 2, 'reversal', 1, '2026-12-10', -2000000, -200000, -2200000)`);
    await rejects(sql`${rev} values (1, 2, 'reversal', 1, '2026-12-10', -2000000, -200000, -2200000)`, /purchase_invoice_reverses_uq/);
    await rejects(sql`${base} values (99, 2, '2026-12-09', 0, 0, 0)`, /purchase_invoice_purchase_receipt_id_purchase_receipt_id_fk/);

    await run(sql`insert into purchase_receipt (receipt_no, partner_id, item_id, warehouse_id, qty, received_on) values ('RC-2', 2, 2, 1, 1, '2026-12-09')`);
    await rejects(sql`${base} values (2, 2, '2026-12-09', 100, 10, 100)`, /purchase_invoice_total_check/);
    await rejects(sql`${base} values (2, 2, '2026-12-09', -100, 0, -100)`, /purchase_invoice_amount_check/);
    await rejects(sql`${base} values (2, 2, '2026-12-09', 100, -10, 90)`, /purchase_invoice_amount_check/);
    await rejects(sql`${base} values (2, 99, '2026-12-09', 0, 0, 0)`, /purchase_invoice_partner_id_partner_id_fk/);
    // 해외 공급처(부가세 0)
    await run(sql`insert into purchase_invoice (purchase_receipt_id, partner_id, invoiced_on, supply_amount, total_amount) values (2, 2, '2026-12-09', 100, 100)`);
    const rows = await testDb().execute(sql`select vat_amount::text as vat, total_amount::text as total from purchase_invoice order by id`);
    expect(rows.rows).toEqual([
      { vat: "200000.00", total: "2200000.00" },
      { vat: "-200000.00", total: "-2200000.00" },
      { vat: "0.00", total: "100.00" },
    ]);
  });
});

describe("payment", () => {
  it("방향은 in·out, 금액은 양수, 거래처 필수. 같은 날 여러 건이 된다", async () => {
    const base = sql`insert into payment (partner_id, direction, amount, paid_on`;
    await run(sql`${base}, method, created_by) values (1, 'in', 6600000, '2026-12-10', '계좌이체', 1)`);
    await run(sql`${base}) values (1, 'in', 0.01, '2026-12-10')`);
    await run(sql`${base}) values (2, 'out', 2200000, '2026-12-10')`);
    await rejects(sql`${base}) values (1, 'refund', 1, '2026-12-10')`, /payment_direction_check/);
    await rejects(sql`${base}) values (1, 'in', 0, '2026-12-10')`, /payment_amount_check/);
    await rejects(sql`${base}) values (1, 'in', -1, '2026-12-10')`, /payment_amount_check/);
    await rejects(sql`${base}) values (99, 'in', 1, '2026-12-10')`, /payment_partner_id_partner_id_fk/);
    await rejects(sql`insert into payment (partner_id, amount, paid_on) values (1, 1, '2026-12-10')`, /direction/);
    const sum = await testDb().execute(
      sql`select direction, sum(amount)::text as total from payment group by direction order by direction`,
    );
    expect(sum.rows).toEqual([
      { direction: "in", total: "6600000.01" },
      { direction: "out", total: "2200000.00" },
    ]);
  });
});

describe("period_cost_input", () => {
  it("월은 그 달의 1일, (월, 항목)당 1행, 항목명은 공백 불가, 금액은 0 이상", async () => {
    const base = sql`insert into period_cost_input (period_month, label, amount)`;
    await run(sql`${base} values ('2026-12-01', '[샘플] 기타비용', 1000000)`);
    await run(sql`${base} values ('2026-12-01', '[샘플] 임차료', 0)`);
    await run(sql`${base} values ('2027-01-01', '[샘플] 기타비용', 500000)`);
    await rejects(sql`${base} values ('2026-12-01', '[샘플] 기타비용', 1)`, /period_cost_input_month_label_uq/);
    await rejects(sql`${base} values ('2026-12-02', '[샘플] 기타비용', 1)`, /period_cost_input_month_check/);
    await rejects(sql`${base} values ('2026-12-01', '   ', 1)`, /period_cost_input_label_check/);
    await rejects(sql`${base} values ('2026-12-01', '[샘플] 인건비', -1)`, /period_cost_input_amount_check/);
    const sum = await testDb().execute(sql`select sum(amount)::text as total from period_cost_input where period_month = '2026-12-01'`);
    expect(sum.rows).toEqual([{ total: "1000000.00" }]);
  });
});
