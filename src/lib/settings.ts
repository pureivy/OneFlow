import { eq, sql } from "drizzle-orm";
import { appSetting } from "@/db/schema";
import { getDb, type DbOrTx } from "./db";

export const COMPANY_NAME_KEY = "company_name";
export const DEFAULT_COMPANY_NAME = "(주)알앤알코리아";

export async function getSetting<T = unknown>(key: string, db: DbOrTx = getDb()): Promise<T | null> {
  const rows = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, key)).limit(1);
  return rows.length > 0 ? (rows[0].value as T) : null;
}

export async function setSetting(db: DbOrTx, key: string, value: unknown): Promise<void> {
  await db
    .insert(appSetting)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSetting.key, set: { value, updatedAt: sql`now()` } });
}

export async function getCompanyName(db: DbOrTx = getDb()): Promise<string> {
  const name = await getSetting<string>(COMPANY_NAME_KEY, db);
  return typeof name === "string" && name.trim() !== "" ? name : DEFAULT_COMPANY_NAME;
}
