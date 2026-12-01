"use client";

import * as React from "react";
import { Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { savePeriodPlanAction } from "../task-actions";
import { TASK_TEXT_MAX } from "../task-validators";

/** 주·월 보기 상단의 목표·실적 메모(개인 또는 부서). 실적 수치는 저장하지 않고 같은 기간의 업무 집계로 보여 준다. */
export function PeriodPlanForm({
  scope,
  departmentId,
  periodType,
  periodStart,
  goalsText,
  resultText,
}: {
  scope: "employee" | "department";
  departmentId?: number;
  periodType: "week" | "month";
  periodStart: string;
  goalsText: string | null;
  resultText: string | null;
}) {
  const id = React.useId();
  return (
    <ActionForm action={savePeriodPlanAction} className="flex flex-col gap-3" key={`${scope}-${departmentId ?? 0}-${periodType}-${periodStart}`}>
      {(errors) => (
        <>
          <input type="hidden" name="scope" value={scope} />
          {departmentId !== undefined ? <input type="hidden" name="departmentId" value={departmentId} /> : null}
          <input type="hidden" name="periodType" value={periodType} />
          <input type="hidden" name="periodStart" value={periodStart} />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="목표" htmlFor={`${id}-goals`} error={errors?.goalsText}>
              <Textarea id={`${id}-goals`} name="goalsText" rows={3} maxLength={TASK_TEXT_MAX} defaultValue={goalsText ?? ""} />
            </Field>
            <Field label="실적" htmlFor={`${id}-result`} error={errors?.resultText}>
              <Textarea id={`${id}-result`} name="resultText" rows={3} maxLength={TASK_TEXT_MAX} defaultValue={resultText ?? ""} />
            </Field>
          </div>
          <ActionSubmit size="sm" variant="secondary" className="self-start">메모 저장</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}
