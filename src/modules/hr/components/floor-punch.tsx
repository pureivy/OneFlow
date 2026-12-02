"use client";

import * as React from "react";
import { FloorButton } from "@/components/ui/floor-button";
import type { ActionResult } from "@/lib/action";
import { formatClock } from "../calc";
import { floorClockInAction, floorClockOutAction, type FloorPunchData } from "../floor-actions";
import { MISTAKEN_CLOCK_OUT_HINT } from "../labels";
import type { PunchState } from "../queries";

/**
 * 현장 홈의 출근·퇴근(PIN 으로 확인된 작업자, 근무 형태가 있는 사람에게만). 큰 버튼 두 개 — 두 의도다.
 * 요청 번호는 서버가 발급해 넘기고, **성공한 뒤에만** 응답의 다음 번호로 바꾼다(재전송·두 번 누름에도 한 번만 기록).
 * 누른 뒤 "이름 · 시각 · 출근"을 크게 보여 준다.
 */
export function FloorPunch({ state, requestId: initialRequestId }: { state: PunchState; requestId: string }) {
  const [requestId, setRequestId] = React.useState(initialRequestId);
  const [result, setResult] = React.useState<ActionResult<FloorPunchData> | null>(null);
  const [pending, startTransition] = React.useTransition();
  const run = (action: typeof floorClockInAction) =>
    startTransition(async () => {
      const formData = new FormData();
      formData.set("requestId", requestId);
      const next = await action(null, formData);
      setResult(next);
      if (next.ok && next.data) setRequestId(next.data.nextRequestId);
    });
  const record = state.today ?? (state.open ? { inMin: state.open.inMin, outMin: null } : null);
  return (
    <section className="mb-6 rounded-xl border border-line bg-surface p-4" data-testid="floor-punch" aria-label="출퇴근">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xl font-semibold text-ink">출퇴근</h2>
        <p className="text-base text-muted" data-testid="floor-punch-status">
          {record ? `출근 ${formatClock(record.inMin)}${record.outMin !== null ? ` · 퇴근 ${formatClock(record.outMin)}` : " · 근무 중"}` : "오늘 출근 기록이 없습니다."}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <FloorButton className="h-24 w-full text-2xl" disabled={pending || !state.canClockIn} onClick={() => run(floorClockInAction)} data-testid="floor-punch-in">
          출근
        </FloorButton>
        <FloorButton variant="secondary" className="h-24 w-full text-2xl" disabled={pending || !state.canClockOut} onClick={() => run(floorClockOutAction)} data-testid="floor-punch-out">
          퇴근
        </FloorButton>
      </div>
      {result ? (
        <p
          role={result.ok ? "status" : "alert"}
          data-testid="floor-punch-message"
          className={result.ok ? "mt-3 rounded-xl bg-success-soft px-4 py-3 text-2xl font-semibold text-success" : "mt-3 rounded-xl bg-danger-soft px-4 py-3 text-xl font-semibold text-danger"}
        >
          {result.ok ? result.message : result.error}
        </p>
      ) : null}
      <p className="mt-3 text-base text-muted">{MISTAKEN_CLOCK_OUT_HINT}</p>
    </section>
  );
}
