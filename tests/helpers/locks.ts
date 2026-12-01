import { sql, type SQL } from "drizzle-orm";
import { testDb } from "./db";

/**
 * 잠금 순서를 강제로 엇갈리게 만드는 통합 테스트 도우미.
 *
 * 쓰는 법
 *   const gate = await holdLock(sql`select id from item where id = ${id} for update`);  // 세 번째 커넥션이 행을 쥔다
 *   const t1 = db.transaction(…);            // 그 행에서 멈춘다
 *   await waitForLockWaiters(1);             // 실제로 잠금을 기다리는 것을 확인한 뒤
 *   const t2 = db.transaction(…);
 *   await waitForLockWaiters(2);
 *   await gate.release();                    // 둘을 한꺼번에 풀어 준다
 */

/** 이 DB 에서 잠금을 기다리는 백엔드 수 */
export async function countLockWaiters(): Promise<number> {
  const result = await testDb().execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return result.rows[0].n;
}

/** 잠금을 기다리는 백엔드가 n 개 이상이 될 때까지 기다린다. 시간 안에 안 되면 오류. */
export async function waitForLockWaiters(n: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const waiting = await countLockWaiters();
    if (waiting >= n) return;
    if (Date.now() > deadline) throw new Error(`잠금을 기다리는 트랜잭션이 ${n}개가 되지 않았습니다(현재 ${waiting}개).`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** 별도 커넥션의 트랜잭션에서 lockSql 을 실행해 잠금을 쥔 채로 돌아온다. release() 가 커밋한다. */
export async function holdLock(lockSql: SQL): Promise<{ release: () => Promise<void> }> {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  let acquired!: () => void;
  let failed!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    acquired = resolve;
    failed = reject;
  });
  const holder = testDb()
    .transaction(async (tx) => {
      await tx.execute(lockSql);
      acquired();
      await opened;
    })
    .catch((error: unknown) => failed(error));
  await ready;
  return {
    release: async () => {
      open();
      await holder;
    },
  };
}
