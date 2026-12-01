"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireFloorWorker } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { newPadRequestId, withPadRequest } from "@/modules/inventory/pad-request";
import { resolveMaterialScan, type ScannedMaterial } from "./result-queries";
import { completeWorkOrder, recordQcChecks, registerProductionResult, startWorkOrder } from "./result-service";
import { floorCompleteSchema, floorQcSchema, floorResultSchema, floorStartSchema } from "./result-validators";

/**
 * 현장 패드의 생산 액션(M7): 작업 시작 · 실적 등록 · 품질 점검 기록 · 완료 · 투입 LOT 스캔 조회.
 *
 * - 모두 `requireFloorWorker()` 로 시작한다(단말 계정 + PIN 으로 확인된 작업자) + `production.record`.
 *   작업자는 요청 본문이 아니라 서버 세션에서 읽는다. 사무 계정은 이 액션을 쓰지 못한다.
 * - 쓰는 액션은 모두 `withPadRequest` 로 감싼다. 같은 요청 번호가 다시 오면 다시 처리하지 않고 처음 결과를 돌려준다.
 *   클라이언트는 **성공한 뒤에만** 응답의 `nextRequestId` 로 번호를 바꾼다.
 */
export type FloorProductionData = { nextRequestId: string; replayed: boolean };
export type FloorResultData = FloorProductionData & { lotNo: string | null; goodQty: string };
export type FloorQcData = FloorProductionData & { failed: number };
export type FloorCompleteData = FloorProductionData & { woNo: string; goodQty: string; held: boolean };

async function requireProductionWorker() {
  const session = await requireFloorWorker();
  if (!can(session.user, "production.record")) throw new ForbiddenError();
  return session;
}

function revalidateProduction(): void {
  revalidatePath("/floor/production");
  revalidatePath("/production");
  revalidatePath("/inventory");
  revalidatePath("/orders");
  revalidatePath("/dashboard");
}

/** 작업 시작: 지시 확정 → 작업 중. PIN 으로 확인된 작업자와 함께 고른 작업자의 작업시간 구간을 연다. */
export async function floorStartWorkOrderAction(_prev: ActionResult<FloorProductionData> | null, formData: FormData): Promise<ActionResult<FloorProductionData>> {
  return runAction(async () => {
    const { user, worker } = await requireProductionWorker();
    const { requestId, workOrderId, extraWorkerIds } = floorStartSchema.parse(formToObject(formData));
    const at = await now();
    const { replayed } = await withTx((tx) =>
      withPadRequest(
        tx,
        requestId,
        "floor.production.start",
        () => startWorkOrder(tx, { actor: user, workOrderId, workerEmployeeIds: [worker.employeeId, ...extraWorkerIds], now: at }),
        { userId: user.id, actingEmployeeId: worker.employeeId },
      ),
    );
    revalidateProduction();
    return { ok: true, message: "작업을 시작했습니다.", data: { nextRequestId: newPadRequestId(), replayed } };
  });
}

/** 실적 등록: 한 트랜잭션에서 자재 출고(−)와 양품 입고(+). */
export async function floorRegisterResultAction(_prev: ActionResult<FloorResultData> | null, formData: FormData): Promise<ActionResult<FloorResultData>> {
  return runAction(async () => {
    const { user, worker } = await requireProductionWorker();
    const { requestId, ...input } = floorResultSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const { result, replayed } = await withTx((tx) =>
      withPadRequest(tx, requestId, "floor.production.result", () => registerProductionResult(tx, { actor: user, input, today: todayStr, now: at }), {
        userId: user.id,
        actingEmployeeId: worker.employeeId,
      }),
    );
    revalidateProduction();
    return { ok: true, message: "실적을 등록했습니다.", data: { nextRequestId: newPadRequestId(), replayed, lotNo: result.lotNo, goodQty: result.goodQty } };
  });
}

/** 품질 점검 기록. 범위를 벗어난 값은 부적합으로 저장되고 부서장 확인 전까지 미해결이다. */
export async function floorRecordQcAction(_prev: ActionResult<FloorQcData> | null, formData: FormData): Promise<ActionResult<FloorQcData>> {
  return runAction(async () => {
    const { user, worker } = await requireProductionWorker();
    const { requestId, workOrderId, entries } = floorQcSchema.parse(formToObject(formData));
    const at = await now();
    const { result, replayed } = await withTx((tx) =>
      withPadRequest(tx, requestId, "floor.production.qc", () => recordQcChecks(tx, { actor: user, workOrderId, entries, now: at }), { userId: user.id, actingEmployeeId: worker.employeeId }),
    );
    revalidateProduction();
    return {
      ok: true,
      message: result.failed > 0 ? `점검을 기록했습니다. 부적합 ${result.failed}건: ${result.failedLabels.join(", ")}` : "점검을 기록했습니다.",
      data: { nextRequestId: newPadRequestId(), replayed, failed: result.failed },
    };
  });
}

/** 완료: 상태 전이 + 작업시간·원가 확정 + 생산 LOT 해제(미해결 부적합이 있으면 보류). 원장은 쓰지 않는다. */
export async function floorCompleteWorkOrderAction(_prev: ActionResult<FloorCompleteData> | null, formData: FormData): Promise<ActionResult<FloorCompleteData>> {
  return runAction(async () => {
    const { user, worker } = await requireProductionWorker();
    const { requestId, workOrderId, workMinutes } = floorCompleteSchema.parse(formToObject(formData));
    const at = await now();
    const { result, replayed } = await withTx((tx) =>
      withPadRequest(tx, requestId, "floor.production.complete", () => completeWorkOrder(tx, { actor: user, workOrderId, workMinutes, now: at }), { userId: user.id, actingEmployeeId: worker.employeeId }),
    );
    revalidateProduction();
    const held = result.lots.some((l) => l.status === "hold");
    return {
      ok: true,
      message: held ? `${result.woNo} 을 완료했습니다. 미해결 부적합이 있어 생산 LOT 은 보류 상태입니다.` : `${result.woNo} 을 완료했습니다.`,
      data: { nextRequestId: newPadRequestId(), replayed, woNo: result.woNo, goodQty: result.goodQty, held },
    };
  });
}

const scanSchema = z.object({
  workOrderId: z.coerce.number({ error: "생산지시를 찾을 수 없습니다." }).int().positive("생산지시를 찾을 수 없습니다."),
  code: z.string({ error: "라벨을 읽지 못했습니다." }).trim().min(1, "라벨을 읽지 못했습니다.").max(64, "라벨을 읽지 못했습니다."),
});

/** 투입할 LOT 라벨 조회(읽기 전용). 투입할 수 없는 LOT 은 이유를 오류로 돌려준다. */
export async function floorScanMaterialAction(_prev: ActionResult<Extract<ScannedMaterial, { ok: true }>> | null, formData: FormData): Promise<ActionResult<Extract<ScannedMaterial, { ok: true }>>> {
  return runAction(async () => {
    await requireProductionWorker();
    const { workOrderId, code } = scanSchema.parse(formToObject(formData));
    const found = await resolveMaterialScan(workOrderId, code, await today());
    if (!found.ok) return { ok: false, error: found.error };
    return { ok: true, data: found };
  });
}
