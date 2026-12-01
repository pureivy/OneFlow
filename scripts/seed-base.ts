import { seedBase } from "@/db/seed/base";
import { today } from "@/lib/clock";
import { closeDb, getDb } from "@/lib/db";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { resolveTarget, run, seedOptionsFromEnv } from "./_env";

run(async () => {
  const { url } = resolveTarget();
  const { database } = assertSafeDatabaseUrl(url);
  try {
    await seedBase(getDb(), seedOptionsFromEnv(await today()));
  } finally {
    await closeDb();
  }
  console.log(`기본 시드 완료: ${database}`);
});
