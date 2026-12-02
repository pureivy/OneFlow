"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireFloorWorker } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { formatQty } from "@/lib/decimal";
import { newPadRequestId, withPadRequest } from "@/modules/inventory/pad-request";
import { confirmShipment, pickShipment, resetPick } from "./service";
import { resolveShipScan, type ShipScan } from "./ship-queries";
import { floorConfirmSchema, floorPickSchema, floorResetPickSchema, floorScanSchema } from "./validators";

/**
 * 현장 패드의 출고 액션(M9): 라벨 조회 · 스캔 기록 · 스캔 취소 · 출고 확정.
 * - 모두 `requireFloorWorker()`(단말 계정 + PIN 작업자) + `shipment.scan`. 작업자는 서버 세션에서 읽는다.
 * - 쓰는 액션은 `withPadRequest` 로 감싼다. 거부는 던져서 트랜잭션째 되돌리므로(요청 번호 선점도 사라진다)
 *   같은 번호로 다른 스캔을 다시 보낼 수 있다. 클라이언트는 성공한 뒤에만 `nextRequestId` 로 바꾼다.
 */
export type FloorShipData = { nextRequestId: string; replayed: boolean };
export type FloorConfirmData = FloorShipData & { shipmentNo: string; isPartial: boolean };

async function requireShipWorker() {
  const session = await requireFloorWorker();
  if (!can(session.user, "shipment.scan")) throw new ForbiddenError();
  return session;
}

function revalidateShip(): void {
  for (const path of ["/floor/ship", "/shipments", "/orders", "/inventory", "/dashboard", "/finance"]) revalidatePath(path);
}

/** 찍은 라벨이 이 출고에 맞는지 본다(읽기 전용). 다른 품목이면 화면이 전체 화면으로 막는다. */
export async function floorResolveShipScanAction(_prev: ActionResult<ShipScan> | null, formData: FormData): Promise<ActionResult<ShipScan>> {
  return runAction(async () => {
    await requireShipWorker();
    const { shipmentId, code } = floorScanSchema.parse(formToObject(formData));
    return { ok: true, data: await resolveShipScan(shipmentId, code, await today()) };
  });
}

export async function floorPickAction(_prev: ActionResult<FloorShipData> | null, formData: FormData): Promise<ActionResult<FloorShipData>> {
  return runAction(async () => {
    const { user, worker } = await requireShipWorker();
    const { requestId, ...input } = floorPickSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const { result, replayed } = await withTx((tx) =>
      withPadRequest(tx, requestId, "floor.ship.pick", () => pickShipment(tx, { actor: user, employeeId: worker.employeeId, input, today: todayStr, now: at }), { userId: user.id, actingEmployeeId: worker.employeeId }),
    );
    revalidateShip();
    return { ok: true, message: `${result.itemName} ${formatQty(input.qty)} 을 담았습니다(LOT ${result.lotNo}).`, data: { nextRequestId: newPadRequestId(), replayed } };
  });
}

export async function floorResetPickAction(_prev: ActionResult<FloorShipData> | null, formData: FormData): Promise<ActionResult<FloorShipData>> {
  return runAction(async () => {
    const { user, worker } = await requireShipWorker();
    const { requestId, shipmentId, pickId } = floorResetPickSchema.parse(formToObject(formData));
    const at = await now();
    const { replayed } = await withTx((tx) =>
      withPadRequest(tx, requestId, "floor.ship.reset", async () => (await resetPick(tx, { actor: user, shipmentId, pickId, now: at }), pickId), { userId: user.id, actingEmployeeId: worker.employeeId }),
    );
    revalidateShip();
    return { ok: true, message: "스캔을 지웠습니다.", data: { nextRequestId: newPadRequestId(), replayed } };
  });
}

/** 출고 확정: 재고 차감 + 거래명세서 + 발주 종결 판정. 덜 찍었으면 partial 을 명시해야 한다. */
export async function floorConfirmShipmentAction(_prev: ActionResult<FloorConfirmData> | null, formData: FormData): Promise<ActionResult<FloorConfirmData>> {
  return runAction(async () => {
    const { user, worker } = await requireShipWorker();
    const { requestId, shipmentId, partial } = floorConfirmSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const { result, replayed } = await withTx((tx) =>
      withPadRequest(tx, requestId, "floor.ship.confirm", () => confirmShipment(tx, { actor: user, employeeId: worker.employeeId, shipmentId, partial, today: todayStr, now: at }), { userId: user.id, actingEmployeeId: worker.employeeId }),
    );
    revalidateShip();
    return {
      ok: true,
      message: result.isPartial ? `${result.shipmentNo} 을 부분출고로 확정했습니다.` : `${result.shipmentNo} 출고를 확정했습니다.`,
      data: { nextRequestId: newPadRequestId(), replayed, shipmentNo: result.shipmentNo, isPartial: result.isPartial },
    };
  });
}
