import { resetDatabase } from "@/db/migrate";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { resolveTarget, run } from "./_env";

/** DB 를 비우고 마이그레이션을 다시 적용한다. 시드는 넣지 않는다(pnpm db:seed 또는 db:seed:demo). */
run(async () => {
  const { url } = resolveTarget();
  const { database } = assertSafeDatabaseUrl(url);
  await resetDatabase(url);
  console.log(`초기화 완료(스키마 삭제 후 마이그레이션 적용): ${database}`);
});
