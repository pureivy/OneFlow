import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dropAllSchemas, migrateDatabase, resetDatabase, truncateAllTables } from "@/db/migrate";
import { closeDb } from "@/lib/db";
import { UnsafeDatabaseError } from "@/lib/db-guard";
import { testDb } from "../helpers/db";
import { testDatabaseUrl } from "../helpers/env";

/**
 * 지금까지의 마이그레이션이 만드는 테이블 전체(CLAUDE.md "테이블 목록"의 M0~M13 전부).
 * 정확히 이 집합이어야 한다. 표에 없는 테이블이 끼어들면 실패한다.
 */
const TABLES = [
  // master.ts · system.ts (M0, ai_report 는 M12)
  "ai_report",
  "app_setting",
  "app_user",
  "attachment",
  "audit_log",
  "department",
  "doc_sequence",
  "employee",
  "item",
  "item_barcode",
  "notification",
  "partner",
  "position",
  "position_assignment",
  "session",
  "warehouse",
  // company.ts (M1)
  "certification",
  "company_history",
  "company_profile",
  "exhibition",
  "export_record",
  "intellectual_property",
  // work.ts (M2~M3)
  "daily_report",
  "manual",
  "manual_version",
  "period_plan",
  "position_duty",
  "recurring_task_template",
  "task",
  // inventory.ts (M4)
  "bom",
  "bom_line",
  "lot",
  "pad_request",
  "stock_ledger",
  // sales.ts (M5)
  "partner_item_price",
  "sales_lead",
  "sales_order",
  "sales_order_change",
  "sales_order_line",
  // production.ts (M6~M7)
  "material_consumption",
  "production_result",
  "production_worker",
  "qc_check",
  "qc_record",
  "work_order",
  // shipping.ts (M9)
  "sales_return",
  "sales_return_line",
  "shipment",
  "shipment_line",
  "shipment_pick",
  "transaction_statement",
  // finance.ts (M8 구매 입고 + M10·M11)
  "payment",
  "period_cost_input",
  "purchase_invoice",
  "purchase_order",
  "purchase_order_line",
  "purchase_receipt",
  "sales_invoice",
  // hr.ts (M13 근태·휴가)
  "attendance_record",
  "company_holiday",
  "leave_grant",
  "leave_request",
  "work_term",
  // hr.ts (M14 급여 기록)
  "payroll_run",
  "payroll_slip",
].sort();

async function publicTables(): Promise<string[]> {
  const result = await testDb().execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
  );
  return result.rows.map((r) => r.tablename);
}

describe("마이그레이션", () => {
  it("빈 DB 에 전체 마이그레이션이 적용된다", async () => {
    const url = testDatabaseUrl();
    await closeDb();
    await dropAllSchemas(url);
    expect(await publicTables()).toEqual([]);

    await closeDb();
    await migrateDatabase(url);
    expect(await publicTables()).toEqual(TABLES);
  });

  it("수기 마이그레이션의 원장 트리거(추가 전용, 음수 잔고 거부)가 설치된다", async () => {
    const triggers = await testDb().execute<{ tgname: string; def: string }>(
      sql`select tgname, pg_get_triggerdef(oid) as def from pg_trigger
          where tgrelid = 'public.stock_ledger'::regclass and not tgisinternal`,
    );
    const byName = new Map(triggers.rows.map((r) => [r.tgname, r.def]));
    expect([...byName.keys()].sort()).toEqual(["stock_ledger_append_only", "stock_ledger_non_negative_balance"]);
    expect(byName.get("stock_ledger_append_only")).toMatch(/BEFORE (UPDATE OR DELETE|DELETE OR UPDATE) ON .*stock_ledger.* FOR EACH ROW/);
    // 0004: 음수 잔고를 막는 두 번째 방어선(동작은 schema-constraints.test.ts)
    expect(byName.get("stock_ledger_non_negative_balance")).toMatch(/AFTER INSERT ON .*stock_ledger.* FOR EACH ROW/);
  });

  it("0007: 발주 변경 이력의 추가 전용 트리거가 설치된다", async () => {
    const triggers = await testDb().execute<{ tgname: string; def: string }>(
      sql`select tgname, pg_get_triggerdef(oid) as def from pg_trigger
          where tgrelid = 'public.sales_order_change'::regclass and not tgisinternal`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toEqual(["sales_order_change_append_only"]);
    expect(triggers.rows[0].def).toMatch(/BEFORE (UPDATE OR DELETE|DELETE OR UPDATE) ON .*sales_order_change.* FOR EACH ROW/);
  });

  it("0013: 확정된 차수의 급여 명세를 고치지 못하게 하는 트리거가 설치된다", async () => {
    const triggers = await testDb().execute<{ tgname: string; def: string }>(
      sql`select tgname, pg_get_triggerdef(oid) as def from pg_trigger
          where tgrelid = 'public.payroll_slip'::regclass and not tgisinternal`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toEqual(["payroll_slip_frozen"]);
    expect(triggers.rows[0].def).toMatch(/BEFORE (UPDATE OR DELETE|DELETE OR UPDATE) ON .*payroll_slip.* FOR EACH ROW EXECUTE FUNCTION .*payroll_slip_reject_frozen_change/);
    // 부모 급여 월에는 트리거가 없다(상태·확정 칸은 CHECK, 삭제는 FK 가 막는다. 동작은 schema-constraints-m14.test.ts)
    const onRun = await testDb().execute(sql`select tgname from pg_trigger where tgrelid = 'public.payroll_run'::regclass and not tgisinternal`);
    expect(onRun.rows).toEqual([]);
  });

  it("0005·0006: 원장이 가리키는 줄 단위 테이블의 id 는 원장의 ref_id 와 같은 integer 다", async () => {
    const columns = await testDb().execute<{ table_name: string; data_type: string }>(
      sql`select table_name, data_type from information_schema.columns
          where table_schema = 'public' and column_name = 'id'
            and table_name in ('material_consumption','production_result','shipment_pick','purchase_receipt','sales_return_line')
          order by table_name`,
    );
    expect(columns.rows).toEqual(
      ["material_consumption", "production_result", "purchase_receipt", "sales_return_line", "shipment_pick"].map((table_name) => ({ table_name, data_type: "integer" })),
    );
    const refId = await testDb().execute<{ data_type: string }>(
      sql`select data_type from information_schema.columns where table_name = 'stock_ledger' and column_name = 'ref_id'`,
    );
    expect(refId.rows).toEqual([{ data_type: "integer" }]);
  });

  it("0003: handover_drafted_at 컬럼이 생기고, 이미 작성 중이던 인계만 초안으로 옮겨진다", async () => {
    const db = testDb();
    const column = await db.execute<{ data_type: string; is_nullable: string }>(
      sql`select data_type, is_nullable from information_schema.columns
          where table_name = 'position_assignment' and column_name = 'handover_drafted_at'`,
    );
    expect(column.rows).toEqual([{ data_type: "timestamp with time zone", is_nullable: "YES" }]);

    // 마이그레이션 파일의 이관 문장(UPDATE)을 그대로 실행해 대상 행을 확인한다.
    const statements = readFileSync("drizzle/0003_handover_drafted_at.sql", "utf8").split("--> statement-breakpoint");
    const backfill = statements.find((statement) => /^\s*(--.*\n)*\s*UPDATE /m.test(statement));
    expect(backfill).toBeDefined();
    await truncateAllTables(testDatabaseUrl());
    await db.execute(sql`insert into department (code, name, function) values ('D1', 'd', 'sales')`);
    await db.execute(sql`insert into position (code, department_id, name) values ('P1', 1, 'a'), ('P2', 1, 'b'), ('P3', 1, 'c'), ('P4', 1, 'd')`);
    await db.execute(sql`insert into employee (employee_no, name) values ('E1', 'a'), ('E2', 'b')`);
    await db.execute(sql`
      insert into position_assignment (position_id, employee_id, started_on, ended_on, handover_note, handover_to_employee_id, updated_at) values
        (1, 1, '2026-11-01', null, '작성 중 메모', null, '2026-11-20T00:00:00Z'),
        (2, 1, '2026-11-01', null, null, 2, '2026-11-21T00:00:00Z'),
        (3, 1, '2026-11-01', null, null, null, '2026-11-22T00:00:00Z'),
        (4, 1, '2026-11-01', '2026-11-10', '확정된 메모', 2, '2026-11-23T00:00:00Z')`);
    await db.execute(sql.raw(backfill!));
    const rows = await db.execute<{ position_id: number; drafted: string | null }>(
      sql`select position_id, to_char(handover_drafted_at at time zone 'UTC', 'YYYY-MM-DD') as drafted from position_assignment order by position_id`,
    );
    expect(rows.rows).toEqual([
      { position_id: 1, drafted: "2026-11-20" },
      { position_id: 2, drafted: "2026-11-21" },
      { position_id: 3, drafted: null },
      { position_id: 4, drafted: null },
    ]);
  });

  it("두 번 적용해도 오류 없이 그대로다", async () => {
    const before = await publicTables();
    await migrateDatabase(testDatabaseUrl());
    expect(await publicTables()).toEqual(before);
  });

  it("drop·truncate 는 oneflow_ 가 아닌 DB 나 원격 호스트에서 실행되지 않는다", async () => {
    for (const url of [
      "postgres://gepa_office@localhost:5432/postgres",
      "postgres://gepa_office@localhost:5432/rnr_dev",
      "postgres://gepa_office@db.example.com:5432/oneflow_dev",
      "postgres://gepa_office@localhost:5432/oneflow_test?host=db.example.com",
    ]) {
      await expect(dropAllSchemas(url)).rejects.toThrow(UnsafeDatabaseError);
      await expect(resetDatabase(url)).rejects.toThrow(UnsafeDatabaseError);
      await expect(truncateAllTables(url)).rejects.toThrow(UnsafeDatabaseError);
    }
  });

  it("DB 제약: 역할·품목 유형·퇴사일·부서장 1명", async () => {
    const db = testDb();
    await truncateAllTables(testDatabaseUrl());
    await expect(
      db.execute(sql`insert into app_user (login_id, password_hash, role) values ('X1', 'h', 'operator')`),
    ).rejects.toThrow();
    await expect(
      db.execute(sql`insert into item (code, name, item_type, unit) values ('I1', 'n', 'box', '개')`),
    ).rejects.toThrow();
    await expect(
      db.execute(sql`insert into employee (employee_no, name, status) values ('E1', 'n', 'resigned')`),
    ).rejects.toThrow();
    await db.execute(sql`insert into department (code, name, function) values ('D1', 'd', 'sales')`);
    await db.execute(sql`insert into position (code, department_id, name, is_head) values ('P1', 1, 'head', true)`);
    await expect(
      db.execute(sql`insert into position (code, department_id, name, is_head) values ('P2', 1, 'head2', true)`),
    ).rejects.toThrow();
  });
});
