import { Client } from "pg";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { LANES, laneDatabaseUrl } from "@/lib/lane";
import { run, TARGETS } from "./_env";

/**
 * oneflow_dev / oneflow_test / oneflow_e2e 와 병렬 작업 갈래용 DB 6개
 * (oneflow_test_a·b·c, oneflow_e2e_a·b·c — lib/lane.ts)가 없으면 만든다. OF_LANE 값과 무관하게 전부 만든다.
 *
 * CREATE DATABASE 는 어떤 DB 에든 접속해 있어야 실행할 수 있다. 이미 있는 oneflow_ DB 가 있으면 거기에 접속해 만든다.
 * 셋 다 없을 때(새 PC 의 첫 실행)는 유지보수 DB(postgres)에 접속해야 하는데, 이 저장소의 스크립트는
 * oneflow_ 로 시작하지 않는 DB 에 스스로 접속하지 않는다. 그때는 멈추고 방법 두 가지를 안내한다.
 *   1) `createdb -E UTF8 -T template0 oneflow_dev` 를 직접 실행한 뒤 다시 `pnpm db:create`
 *   2) `pnpm db:create --allow-maintenance-db` — postgres DB 에 접속해 pg_database 조회와
 *      CREATE DATABASE oneflow_* 두 가지만 한다(다른 DB 의 내용은 읽지도 바꾸지도 않는다).
 */
export const ALLOW_MAINTENANCE_FLAG = "--allow-maintenance-db";

async function tryConnect(url: string): Promise<Client | null> {
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
    return client;
  } catch {
    return null;
  }
}

run(async () => {
  const baseUrls = Object.values(TARGETS).map((key) => {
    const url = process.env[key];
    if (!url) throw new Error(`${key} 이 설정되지 않았습니다(.env.local 확인).`);
    return { key, url };
  });
  const laneUrls = baseUrls
    .filter(({ key }) => key !== TARGETS.dev)
    .flatMap(({ url }) => LANES.map((lane) => laneDatabaseUrl(url, lane)));
  const urls = [...baseUrls.map(({ url }) => url), ...laneUrls].map((url) => ({ url, ...assertSafeDatabaseUrl(url) }));

  let admin: Client | null = null;
  for (const { url } of urls) {
    admin = await tryConnect(url);
    if (admin) break;
  }
  if (!admin) {
    if (!process.argv.includes(ALLOW_MAINTENANCE_FLAG)) {
      throw new Error(
        [
          "접속할 수 있는 oneflow_ DB 가 하나도 없습니다(처음 실행이거나 PostgreSQL 이 꺼져 있음).",
          "이 스크립트는 oneflow_ 로 시작하지 않는 DB 에 스스로 접속하지 않습니다. 아래 중 하나를 실행하세요.",
          `  1) createdb -E UTF8 -T template0 ${urls[0].database}  →  pnpm db:create`,
          `  2) pnpm db:create ${ALLOW_MAINTENANCE_FLAG}   (postgres DB 에 접속해 조회와 CREATE DATABASE oneflow_* 만 실행)`,
        ].join("\n"),
      );
    }
    const maintenance = new URL(urls[0].url);
    maintenance.pathname = "/postgres";
    admin = await tryConnect(maintenance.toString());
    if (admin) console.log("유지보수 DB(postgres)에 접속했습니다. pg_database 조회와 CREATE DATABASE oneflow_* 만 실행합니다.");
  }
  if (!admin) throw new Error("PostgreSQL 에 접속할 수 없습니다(localhost:5432 실행 여부 확인).");

  try {
    for (const { database } of urls) {
      const exists = await admin.query("select 1 from pg_database where datname = $1", [database]);
      if (exists.rowCount && exists.rowCount > 0) {
        console.log(`있음: ${database}`);
        continue;
      }
      // database 는 가드가 ^oneflow_[a-z0-9_]+$ 로 검증한 값이다.
      await admin.query(`create database "${database}" encoding 'UTF8' template template0`);
      console.log(`생성: ${database}`);
    }
  } finally {
    await admin.end();
  }
});
