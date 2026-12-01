import { migrateDatabase } from "@/db/migrate";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { resolveTarget, run } from "./_env";

run(async () => {
  const { url } = resolveTarget();
  const { database } = assertSafeDatabaseUrl(url);
  await migrateDatabase(url);
  console.log(`마이그레이션 적용 완료: ${database}`);
});
