import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";

/**
 * DB 접근 규약
 * - `getDb()`: 앱 전역 커넥션 풀(지연 생성). 읽기 쿼리에 쓴다.
 * - `withTx(fn)`: 쓰기는 항상 트랜잭션. service 함수는 첫 인자로 `tx: Tx` 를 받는다.
 * - 이 파일은 Next 전용 모듈(server-only, next/headers)을 가져오지 않는다. 스크립트·vitest 가 함께 쓴다.
 */
export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** 읽기 쿼리 함수가 받는 타입: 풀과 트랜잭션 둘 다 가능 */
export type DbOrTx = Db | Tx;

type Holder = { pool: Pool; db: Db; url: string };
const globalForDb = globalThis as unknown as { __oneflowDb?: Holder };

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 설정되지 않았습니다(.env.local 확인).");
  return url;
}

export function createDb(url: string, max = 10): { pool: Pool; db: Db } {
  const pool = new Pool({ connectionString: url, max });
  return { pool, db: drizzle(pool, { schema }) };
}

export function getDb(): Db {
  const url = databaseUrl();
  const held = globalForDb.__oneflowDb;
  if (held && held.url === url) return held.db;
  const created = createDb(url);
  globalForDb.__oneflowDb = { ...created, url };
  return created.db;
}

/** 쓰기 작업을 한 트랜잭션으로 실행한다. fn 이 던지면 전체 롤백. */
export function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return getDb().transaction(fn);
}

/** 스크립트·테스트 종료 시 풀을 닫는다. */
export async function closeDb(): Promise<void> {
  const held = globalForDb.__oneflowDb;
  if (held) {
    globalForDb.__oneflowDb = undefined;
    await held.pool.end();
  }
}
