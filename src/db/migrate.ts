import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { createDb } from "@/lib/db";

export const MIGRATIONS_FOLDER = path.resolve(process.cwd(), "drizzle");

/** drizzle/ 의 SQL 마이그레이션을 전부 적용한다. 스크립트·vitest·E2E 가 이 함수 하나를 쓴다. */
export async function migrateDatabase(url: string): Promise<void> {
  const { pool, db } = createDb(url, 1);
  try {
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

/**
 * DB 를 빈 상태로 되돌린다(스키마 public·drizzle 삭제 후 public 재생성).
 * 가드: localhost 이고 DB 이름이 oneflow_ 로 시작할 때만.
 */
export async function dropAllSchemas(url: string): Promise<void> {
  assertSafeDatabaseUrl(url);
  const { pool, db } = createDb(url, 1);
  try {
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`drop schema if exists public cascade`);
    await db.execute(sql`create schema public`);
  } finally {
    await pool.end();
  }
}

/** 빈 DB 로 만든 뒤 마이그레이션 전체 적용 */
export async function resetDatabase(url: string): Promise<void> {
  await dropAllSchemas(url);
  await migrateDatabase(url);
}

/** 모든 업무 테이블의 데이터를 지운다(스키마는 유지). 통합 테스트의 파일 간 초기화용. */
export async function truncateAllTables(url: string): Promise<void> {
  assertSafeDatabaseUrl(url);
  const { pool, db } = createDb(url, 1);
  try {
    const result = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'`,
    );
    const names = result.rows.map((r) => `"public"."${r.tablename.replace(/"/g, '""')}"`);
    if (names.length > 0) {
      await db.execute(sql.raw(`truncate table ${names.join(", ")} restart identity cascade`));
    }
  } finally {
    await pool.end();
  }
}
