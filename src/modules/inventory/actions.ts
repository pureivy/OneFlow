"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { setActiveSchema } from "@/modules/master/validators";
import {
  adjustStock,
  changeLotStatus,
  receiveStock,
  saveBom,
  saveItem,
  saveWarehouse,
  scrapStock,
  setItemActive,
  setWarehouseActive,
  transferStock,
} from "./service";
import { isExpiredOn } from "./scan";
import {
  adjustStockSchema,
  bomLinesSchema,
  bomSchema,
  itemSchema,
  lotStatusSchema,
  openingLinesSchema,
  openingStockSchema,
  scrapStockSchema,
  transferStockSchema,
  warehouseSchema,
} from "./validators";

export async function saveItemAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    // 바코드는 한 칸(textarea)에 줄바꿈으로 여러 개를 넣는다. 스키마가 나눠서 검증한다.
    const input = itemSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveItem(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "품목을 저장했습니다." };
  });
}

export async function setItemActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setItemActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}

export async function saveWarehouseAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = warehouseSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveWarehouse(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "창고를 저장했습니다." };
  });
}

export async function setWarehouseActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setWarehouseActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}

// ───────────────────────── 재고 ─────────────────────────

/** 여러 줄 입력(JSON)을 검증한다. 틀린 줄은 "n번째 줄: 문구"로 알려 준다. */
function parseLines<T>(schema: z.ZodType<T>, raw: unknown[]): T {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const index = typeof issue.path[0] === "number" ? issue.path[0] : null;
  throw new UserError(index === null ? issue.message : `${index + 1}번째 줄: ${issue.message}`);
}

/** 기초재고 등록: 줄마다 LOT 을 만들고 원장에 기초재고(+)를 쓴다. */
export async function registerOpeningStockAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("inventory.opening");
    const { lines: raw } = openingStockSchema.parse(formToObject(formData));
    const lines = parseLines(openingLinesSchema, raw);
    const canCost = can(user, "view_amount");
    const [at, todayStr] = [await now(), await today()];
    const received = await withTx((tx) =>
      receiveStock(tx, {
        actor: user,
        kind: "opening",
        // 단가는 금액 권한이 있는 사람만 넣는다(읽지 못하는 값을 쓰지 않게). 없으면 비워 두고 나중에 권한자가 정한다.
        lines: lines.map((l) => ({ ...l, expiresOn: l.expiresOn ?? undefined, unitCost: canCost ? l.unitCost : null })),
        today: todayStr,
        now: at,
      }),
    );
    revalidatePath("/inventory");
    // 소비기한이 이미 지난 LOT 은 등록은 되지만 가용재고에 들어가지 않는다. 왜 가용이 0 인지 모르고 지나가지 않게 알려 준다.
    const expired = received.filter((r) => isExpiredOn(r.expiresOn, todayStr)).length;
    const note = expired > 0 ? ` 이 중 ${expired}건은 소비기한이 이미 지나 가용재고에 들어가지 않습니다.` : "";
    return { ok: true, message: `기초재고 ${lines.length}건을 등록했습니다.${note}` };
  });
}

export async function adjustStockAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("inventory.adjust");
    const input = adjustStockSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => adjustStock(tx, { actor: user, ...input, now: at }));
    revalidatePath("/inventory");
    return { ok: true, message: "재고를 조정했습니다." };
  });
}

/**
 * 창고 간 이동(사무 화면). 현장 단말 계정도 inventory.edit 를 갖지만, 단말은 PIN 으로 확인된 작업자가 있어야 하므로
 * 이 액션이 아니라 패드 전용 액션(M8, requireFloorWorker)으로만 이동한다.
 */
export async function transferStockAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("inventory.edit");
    if (user.role === "floor") throw new ForbiddenError();
    const input = transferStockSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => transferStock(tx, { actor: user, ...input, now: at }));
    revalidatePath("/inventory");
    return { ok: true, message: "창고를 옮겼습니다." };
  });
}

export async function scrapStockAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("inventory.adjust");
    const input = scrapStockSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => scrapStock(tx, { actor: user, ...input, now: at }));
    revalidatePath("/inventory");
    return { ok: true, message: "폐기로 기록했습니다." };
  });
}

/** LOT 보류·해제·부적합(부서장 이상, 사유 필수) */
export async function changeLotStatusAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("inventory.adjust");
    const input = lotStatusSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => changeLotStatus(tx, { actor: user, ...input, now: at }));
    revalidatePath("/inventory");
    return { ok: true, message: "LOT 상태를 바꿨습니다." };
  });
}

/** BOM 저장: 고칠 때마다 새 버전이 된다. */
export async function saveBomAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("bom.edit");
    const { lines: raw, ...head } = bomSchema.parse(formToObject(formData));
    const lines = parseLines(bomLinesSchema, raw);
    const at = await now();
    const saved = await withTx((tx) => saveBom(tx, { actor: user, input: { ...head, lines }, now: at }));
    revalidatePath("/inventory");
    return { ok: true, message: `BOM ${saved.versionNo}번째 버전을 저장했습니다.` };
  });
}
