"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { formatAmount } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { deletePeriodCostAction, savePeriodCostAction } from "../actions";

/** 월 손익의 기타비용 입력(그 달의 항목·금액). 같은 항목을 다시 저장하면 금액이 바뀐다. */
export function PeriodCostForm({ month }: { month: string }) {
  // 저장에 성공하면 폼을 새로 그려 입력 칸을 비운다(ActionForm 은 입력을 스스로 지우지 않는다).
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={savePeriodCostAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end">
      {(errors) => (
        <>
          <input type="hidden" name="month" value={month.slice(0, 7)} />
          <Field label="기타비용 항목" htmlFor="cost-label" error={errors?.label}>
            <Input id="cost-label" name="label" maxLength={50} placeholder="예: 인건비, 임차료" />
          </Field>
          <Field label="금액(원)" htmlFor="cost-amount" error={errors?.amount}>
            <Input id="cost-amount" name="amount" inputMode="decimal" />
          </Field>
          <ActionSubmit data-testid="cost-save">저장</ActionSubmit>
          <p className="text-sm text-muted sm:col-span-3" data-testid="cost-payroll-notice">급여를 항목으로 넣으면 영업 부서와 AI 보고가 그 금액을 봅니다.</p>
        </>
      )}
    </ActionForm>
  );
}

/** 기타비용 항목 삭제. 영업이익이 바뀌는 일이라 한 번 더 확인한 뒤에 지운다(지운 행은 감사 기록에 남는다). */
export function PeriodCostDelete({ id, label, amount, month }: { id: number; label: string; amount: string; month: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`${label} 삭제`} data-testid="cost-delete">
        삭제
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="기타비용 항목 삭제" description={`${month} · ${label} · ${formatAmount(amount)}원`}>
        <ActionForm action={deletePeriodCostAction} onSuccess={() => setOpen(false)}>
          {() => (
            <>
              <input type="hidden" name="id" value={id} />
              <p className="text-sm text-ink">이 항목을 지우면 {month} 영업이익이 {formatAmount(amount)}원만큼 늘어납니다. 지울까요?</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>취소</Button>
                <ActionSubmit variant="danger" pendingText="삭제 중…" data-testid="cost-delete-confirm">삭제</ActionSubmit>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}
