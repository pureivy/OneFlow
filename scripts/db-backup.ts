import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { resolveTarget, run } from "./_env";

/** pg_dump(custom 형식)로 backups/ 에 백업한다. 복원: pg_restore -d <DB> <파일> */
run(async () => {
  const { url } = resolveTarget();
  const { database } = assertSafeDatabaseUrl(url);
  const dir = path.resolve(process.cwd(), "backups");
  mkdirSync(dir, { recursive: true });
  // 파일 이름의 시각은 서울 기준
  const stamp = new Date(Date.now() + 9 * 3_600_000).toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  const file = path.join(dir, `${database}-${stamp}.dump`);
  const result = spawnSync("pg_dump", ["--format=custom", "--no-owner", "--file", file, "--dbname", url], {
    stdio: "inherit",
  });
  if (result.error) throw new Error(`pg_dump 를 실행할 수 없습니다: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`pg_dump 가 실패했습니다(종료 코드 ${result.status}).`);
  console.log(`백업 완료: ${file} (${statSync(file).size} bytes)`);
});
