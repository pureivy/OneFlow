import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dropAllSchemas, migrateDatabase, resetDatabase, truncateAllTables } from "@/db/migrate";
import { closeDb } from "@/lib/db";
import { UnsafeDatabaseError } from "@/lib/db-guard";
import { testDb } from "../helpers/db";
import { testDatabaseUrl } from "../helpers/env";

const M0_TABLES = [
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
];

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
    const tables = await publicTables();
    for (const name of M0_TABLES) expect(tables, name).toContain(name);
    expect(tables).not.toContain("ai_report");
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
