"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireFloorWorker } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { newPadRequestId, withPadRequest } from "@/modules/inventory/pad-request";
import { clockIn, clockOut } from "./attendance-service";
import { formatClock, minutesFromSeoulMidnight } from "./calc";
import { floorPunchSchema } from "./validators";

/**
 * 현장 패드의 출근·퇴근(M13). `requireFloorWorker()`(단말 계정 + PIN 작업자) + `attendance.punch`.
 * 누구의 기록인지는 요청 본문이 아니라 서버 세션의 작업자에서만 읽는다. 시각은 서버 시계다.
 * `withPadRequest`로 감싸 재전송·두 번 누름에도 한 번만 기록한다. 클라이언트는 성공한 뒤에만 `nextRequestId`로 바꾼다.
 */
export type FloorPunchData = { nextRequestId: string; replayed: boolean; confirm: string };

async function requirePunchWorker() {
  const session = await requireFloorWorker();
  if (!can(session.user, "attendance.punch")) throw new ForbiddenError();
  return session;
}

function punchAction(kind: "in" | "out") {
  return async (formData: FormData): Promise<ActionResult<FloorPunchData>> =>
    runAction(async () => {
      const { user, worker } = await requirePunchWorker();
      const { requestId } = floorPunchSchema.parse(formToObject(formData));
      const at = await now();
      const actor = { id: user.id, employeeId: null, role: user.role, actingEmployeeId: worker.employeeId };
      const { result, replayed } = await withTx((tx) =>
        withPadRequest(
          tx,
          requestId,
          kind === "in" ? "floor.attendance.in" : "floor.attendance.out",
          () => (kind === "in" ? clockIn : clockOut)(tx, { actor, employeeId: worker.employeeId, source: "pad", now: at }),
          { userId: user.id, actingEmployeeId: worker.employeeId },
        ),
      );
      for (const path of ["/floor", "/hr", "/dashboard"]) revalidatePath(path);
      const confirm = `${result.employeeName} · ${formatClock(minutesFromSeoulMidnight(result.workDate, new Date(result.at)))} · ${kind === "in" ? "출근" : "퇴근"}`;
      return { ok: true, message: confirm, data: { nextRequestId: newPadRequestId(), replayed, confirm } };
    });
}

const punchIn = punchAction("in");
const punchOut = punchAction("out");

export async function floorClockInAction(_prev: ActionResult<FloorPunchData> | null, formData: FormData): Promise<ActionResult<FloorPunchData>> {
  return punchIn(formData);
}

export async function floorClockOutAction(_prev: ActionResult<FloorPunchData> | null, formData: FormData): Promise<ActionResult<FloorPunchData>> {
  return punchOut(formData);
}
