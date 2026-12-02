"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { ActionResult } from "@/lib/action";
import { clockInAction, clockOutAction } from "../actions";
import { formatClock } from "../calc";
import { MISTAKEN_CLOCK_OUT_HINT } from "../labels";
import type { PunchState } from "../queries";

/**
 * 사무 화면의 출퇴근 카드(/today 상단, /hr 내 근태). 근무 형태가 있는 본인에게만 그린다(부르는 쪽이 `state.eligible`을 본다).
 * 버튼은 출근·퇴근 두 의도다(토글이 아니다). 시각은 서버 시계로 찍힌다.
 */
export function PunchCard({ state }: { state: PunchState }) {
  const [result, setResult] = React.useState<ActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();
  const run = (action: typeof clockInAction) =>
    startTransition(async () => {
      setResult(await action(null, new FormData()));
    });
  const record = state.today ?? (state.open ? { inMin: state.open.inMin, outMin: null } : null);
  return (
    <Card data-testid="punch-card">
      <CardHeader title="출퇴근" description={state.open && state.open.workDate && !state.today ? `${state.open.workDate} 출근 기록이 열려 있습니다.` : undefined} />
      <CardBody className="flex flex-col gap-3">
        <p className="text-sm text-muted" data-testid="punch-status">
          {record ? (
            <>
              출근 <strong className="tabular-nums text-ink">{formatClock(record.inMin)}</strong>
              {record.outMin !== null ? (
                <>
                  {" "}· 퇴근 <strong className="tabular-nums text-ink">{formatClock(record.outMin)}</strong>
                </>
              ) : (
                " · 근무 중"
              )}
            </>
          ) : (
            "오늘 출근 기록이 없습니다."
          )}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" disabled={pending || !state.canClockIn} onClick={() => run(clockInAction)} data-testid="punch-in">
            출근
          </Button>
          <Button type="button" variant="secondary" disabled={pending || !state.canClockOut} onClick={() => run(clockOutAction)} data-testid="punch-out">
            퇴근
          </Button>
        </div>
        {result ? (
          <p role={result.ok ? "status" : "alert"} data-testid="punch-message" className={result.ok ? "rounded-md bg-success-soft px-3 py-2 text-sm text-success" : "rounded-md bg-danger-soft px-3 py-2 text-sm text-danger"}>
            {result.ok ? result.message : result.error}
          </p>
        ) : null}
        <p className="text-xs text-muted">{MISTAKEN_CLOCK_OUT_HINT}</p>
      </CardBody>
    </Card>
  );
}
