import { seedDemo } from "@/db/seed/demo";
import { today } from "@/lib/clock";
import { closeDb, getDb } from "@/lib/db";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { resolveTarget, run, seedOptionsFromEnv } from "./_env";

run(async () => {
  const { url } = resolveTarget();
  const { database } = assertSafeDatabaseUrl(url);
  try {
    await seedDemo(getDb(), seedOptionsFromEnv(await today()));
  } finally {
    await closeDb();
  }
  console.log(`시연 시드 완료: ${database}`);
});
