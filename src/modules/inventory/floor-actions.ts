"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireFloorWorker } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now, systemNow, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { FLOOR_PIN_LOCK_MINUTES, FLOOR_PIN_MAX_FAILURES } from "@/modules/org/floor-auth-validators";
import { receivePurchase, scrapOnPad } from "./operations";
import { newPadRequestId, withPadRequest } from "./pad-request";
import { adjustStock, transferStock } from "./service";
import { floorAdjustSchema, floorReceiveSchema, floorScrapSchema, floorTransferSchema } from "./validators";

/**
 * 현장 패드의 재고 액션(M8): 입고·이동·조정·폐기.
 *
 * - 모두 `requireFloorWorker()` 로 시작한다(단말 계정 + PIN 으로 확인된 작업자). 작업자는 요청 본문이 아니라 서버 세션에서 읽고,
 *   기록의 `acting_employee_id` 에 남는다. 사무 계정은 이 액션을 쓰지 못한다(사무 화면의 액션은 actions.ts).
 * - 모두 `withPadRequest` 로 감싼다. 같은 요청 번호가 다시 오면 다시 처리하지 않고 처음 결과를 돌려준다.
 * - 성공하면 다음 요청에 쓸 새 요청 번호(`nextRequestId`)를 돌려준다. 클라이언트는 **성공한 뒤에만** 번호를 바꾼다
 *   (실패·재전송에는 같은 번호를 다시 보내야 멱등이 지켜진다).
 */
export type FloorOpData = { nextRequestId: string; replayed: boolean };
export type FloorReceiveData = FloorOpData & { receiptNo: string; lotNo: string; labelBarcode: string };

async function requireFloorInventoryWorker() {
  const session = await requireFloorWorker();
  if (!can(session.user, "floor.inventory")) throw new ForbiddenError();
  return session;
}

function revalidateStock(): void {
  revalidatePath("/floor/stock");
  revalidatePath("/inventory");
}

/** 구매 입고 확정: purchase_receipt + LOT + 원장(구매 입고). 단가는 패드에서 받지 않는다. */
export async function floorReceiveAction(_prev: ActionResult<FloorReceiveData> | null, formData: FormData): Promise<ActionResult<FloorReceiveData>> {
  return runAction(async () => {
    const { user } = await requireFloorInventoryWorker();
    const { requestId, partnerId, ...line } = floorReceiveSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const { result, replayed } = await withTx((tx) =>
      withPadRequest(
        tx,
        requestId,
        "floor.receive",
        () => receivePurchase(tx, { actor: user, partnerId, lines: [line], canSetPrice: false, today: todayStr, now: at }),
        { userId: user.id, actingEmployeeId: user.actingEmployeeId },
      ),
    );
    revalidateStock();
    revalidatePath("/labels");
    // 발주 줄로 받으면 구매발주 잔량·매입이, 단가 없이 받으면 단가 미입력 입고가 바뀐다(M10).
    revalidatePath("/finance");
    revalidatePath("/floor/receive");
    const [received] = result.lines;
    return {
      ok: true,
      message: "입고했습니다.",
      data: { nextRequestId: newPadRequestId(), replayed, receiptNo: result.receiptNo, lotNo: received.lotNo, labelBarcode: received.labelBarcode },
    };
  });
}

/** 창고 간 이동: 한 트랜잭션에 보내는 창고 − 와 받는 창고 + */
export async function floorTransferAction(_prev: ActionResult<FloorOpData> | null, formData: FormData): Promise<ActionResult<FloorOpData>> {
  return runAction(async () => {
    const { user } = await requireFloorInventoryWorker();
    const { requestId, ...input } = floorTransferSchema.parse(formToObject(formData));
    const at = await now();
    const { replayed } = await withTx((tx) =>
      withPadRequest(
        tx,
        requestId,
        "floor.transfer",
        async () => (await transferStock(tx, { actor: user, ...input, now: at })).map((m) => m.id),
        { userId: user.id, actingEmployeeId: user.actingEmployeeId },
      ),
    );
    revalidateStock();
    return { ok: true, message: "창고를 옮겼습니다.", data: { nextRequestId: newPadRequestId(), replayed } };
  });
}

/** 조정: 세어 본 수량을 받아 저장 순간의 현재고와의 차이만 기록한다(사유 필수). */
export async function floorAdjustAction(_prev: ActionResult<FloorOpData> | null, formData: FormData): Promise<ActionResult<FloorOpData>> {
  return runAction(async () => {
    const { user } = await requireFloorInventoryWorker();
    const { requestId, countedQty, ...input } = floorAdjustSchema.parse(formToObject(formData));
    const at = await now();
    const { replayed } = await withTx((tx) =>
      withPadRequest(
        tx,
        requestId,
        "floor.adjust",
        async () => (await adjustStock(tx, { actor: user, ...input, mode: "counted", qty: countedQty, now: at })).id,
        { userId: user.id, actingEmployeeId: user.actingEmployeeId },
      ),
    );
    revalidateStock();
    return { ok: true, message: "재고를 조정했습니다.", data: { nextRequestId: newPadRequestId(), replayed } };
  });
}

/**
 * 폐기: 작업자가 등록하고 부서장(inventory.scrap.approve)이 그 자리에서 PIN 으로 승인한다.
 * PIN 이 틀리면 폐기하지 않고 실패 횟수만 남는다(같은 요청 번호로 다시 시도할 수 있다).
 */
export async function floorScrapAction(_prev: ActionResult<FloorOpData> | null, formData: FormData): Promise<ActionResult<FloorOpData>> {
  return runAction(async () => {
    const { user } = await requireFloorInventoryWorker();
    const input = floorScrapSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => scrapOnPad(tx, { actor: user, ...input, now: at, systemNow: systemNow() }));
    if (!result.ok) {
      if (result.pin.reason === "locked") {
        return { ok: false, error: `승인자 PIN 을 ${FLOOR_PIN_MAX_FAILURES}번 틀려 잠겼습니다. ${FLOOR_PIN_LOCK_MINUTES}분 뒤에 다시 시도해 주세요.` };
      }
      if (result.pin.reason === "not_allowed") return { ok: false, error: "이 직원은 폐기를 승인할 수 없습니다. 물류·생산·관리 부서장에게 확인을 받아 주세요." };
      return {
        ok: false,
        error:
          result.pin.remainingAttempts === null
            ? "승인자 PIN 이 맞지 않습니다."
            : `승인자 PIN 이 맞지 않습니다. ${result.pin.remainingAttempts}번 더 틀리면 ${FLOOR_PIN_LOCK_MINUTES}분 동안 잠깁니다.`,
      };
    }
    revalidateStock();
    return { ok: true, message: `폐기로 기록했습니다. (승인: ${result.approverName})`, data: { nextRequestId: newPadRequestId(), replayed: result.replayed } };
  });
}
