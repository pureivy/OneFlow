import { eq } from "drizzle-orm";
import { appSetting } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { setSetting } from "@/lib/settings";
import { sanitizeColumns, sanitizeCommon, unconfirmedColumns, type EcountColumn, type EcountCommon, type EcountKind } from "./ecount-format";
import { ECOUNT_COLUMNS_KEYS, ECOUNT_COMMON_KEY, getEcountColumns, getEcountCommon } from "./ecount-queries";

/**
 * "이카운트 올리기 자료"의 설정 쓰기(app_setting). Next API 를 쓰지 않는다. 바꿀 때마다 감사 기록을 남긴다.
 * - 열 구성: 판매·구매 각각 `ecount_columns_sales`·`ecount_columns_purchases`(열 배열). 지우면 기본(추정) 구성으로 돌아간다.
 *   모호한 머리글("거래처"·"품목"·"구분"·"창고")에 제안 값이 그대로 든 열은 `confirmed` 가 있어야 저장한다(화면만이 아니라 여기서 막는다).
 * - 공통 설정: `ecount_common`(창고코드·판매/구매 거래유형 코드·통화 코드 대응).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function saveEcountColumns(tx: Tx, args: { actor: Actor; kind: EcountKind; columns: unknown }): Promise<{ columns: EcountColumn[]; changed: boolean }> {
  const columns = sanitizeColumns(args.columns);
  if (!columns) throw new UserError("서식의 열 구성을 읽을 수 없습니다. 머리글을 다시 붙여넣어 주세요.");
  if (columns.every((c) => c.source === "blank")) throw new UserError("값을 넣을 열이 하나도 없습니다. 열마다 넣을 값을 골라 주세요.");
  const unconfirmed = unconfirmedColumns(columns);
  if (unconfirmed.length > 0) {
    throw new UserError(`뜻이 모호한 머리글의 값을 확인해 주세요: ${unconfirmed.map((i) => `${i + 1}열 "${columns[i].header}"`).join(", ")}. 코드를 받는 칸인지 이름을 받는 칸인지 서식에서 확인한 뒤 [확인]을 누르거나 다른 값을 고릅니다.`);
  }
  const before = await getEcountColumns(args.kind, tx);
  if (!before.isDefault && same(before.columns, columns)) return { columns, changed: false };
  const key = ECOUNT_COLUMNS_KEYS[args.kind];
  await setSetting(tx, key, columns);
  await writeAudit(tx, { actor: args.actor, action: before.isDefault ? "create" : "update", entityTable: "app_setting", entityId: key, before: before.isDefault ? undefined : before.columns, after: columns });
  return { columns, changed: true };
}

/** 저장한 열 구성을 지워 기본(추정) 구성으로 되돌린다. */
export async function resetEcountColumns(tx: Tx, args: { actor: Actor; kind: EcountKind }): Promise<{ changed: boolean }> {
  const key = ECOUNT_COLUMNS_KEYS[args.kind];
  const [before] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, key)).for("update").limit(1);
  if (!before) return { changed: false };
  await tx.delete(appSetting).where(eq(appSetting.key, key));
  await writeAudit(tx, { actor: args.actor, action: "delete", entityTable: "app_setting", entityId: key, before: before.value });
  return { changed: true };
}

export async function saveEcountCommon(tx: Tx, args: { actor: Actor; common: unknown }): Promise<{ common: EcountCommon; changed: boolean }> {
  const common = sanitizeCommon(args.common);
  if (!common) throw new UserError("공통 설정을 읽을 수 없습니다. 코드는 30자 이내로 입력해 주세요.");
  const before = await getEcountCommon(tx);
  if (same(before, common)) return { common, changed: false };
  await setSetting(tx, ECOUNT_COMMON_KEY, common);
  await writeAudit(tx, { actor: args.actor, action: "update", entityTable: "app_setting", entityId: ECOUNT_COMMON_KEY, before, after: common });
  return { common, changed: true };
}
