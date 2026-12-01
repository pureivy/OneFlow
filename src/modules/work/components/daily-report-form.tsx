"use client";

import * as React from "react";
import { Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { CheckField } from "@/modules/master/components/master-parts";
import { saveDailyReportAction } from "../task-actions";
import { TASK_TEXT_MAX } from "../task-validators";

export type DailyReportValues = { content: string | null; issuesText: string | null; tomorrowText: string | null; isHighlight: boolean };

/**
 * /today 하단의 업무일지. 오늘 한 일은 완료한 업무에서 읽으므로 다시 적지 않는다.
 * 특이사항만 바로 보이고, 내일 계획·덧붙일 내용은 접혀 있다(적어 둔 것이 있으면 펼쳐서 보여 준다).
 */
export function DailyReportForm({ report }: { report: DailyReportValues | null }) {
  const id = React.useId();
  return (
    <ActionForm action={saveDailyReportAction} className="flex flex-col gap-3">
      {(errors) => (
        <>
          <Field label="특이사항" htmlFor={`${id}-issues`} error={errors?.issuesText}>
            <Textarea
              id={`${id}-issues`}
              name="issuesText"
              rows={3}
              maxLength={TASK_TEXT_MAX}
              defaultValue={report?.issuesText ?? ""}
              placeholder="없으면 비워 두세요"
            />
          </Field>
          <CheckField
            name="isHighlight"
            label="주요 업무보고로 올리기"
            defaultChecked={report?.isHighlight ?? false}
            hint="부서장과 대표의 현황판에 올라갑니다."
          />
          <details className="rounded-md border border-line" open={Boolean(report?.tomorrowText || report?.content)}>
            <summary className="cursor-pointer px-3 py-2.5 text-sm font-medium text-ink select-none">내일 계획 · 덧붙일 내용</summary>
            <div className="flex flex-col gap-3 border-t border-line p-3">
              <Field label="내일 계획" htmlFor={`${id}-tomorrow`} error={errors?.tomorrowText}>
                <Textarea id={`${id}-tomorrow`} name="tomorrowText" rows={3} maxLength={TASK_TEXT_MAX} defaultValue={report?.tomorrowText ?? ""} />
              </Field>
              <Field label="덧붙일 내용" htmlFor={`${id}-content`} hint="완료한 업무 목록 말고 더 적을 것" error={errors?.content}>
                <Textarea id={`${id}-content`} name="content" rows={3} maxLength={TASK_TEXT_MAX} defaultValue={report?.content ?? ""} />
              </Field>
            </div>
          </details>
          <ActionSubmit className="self-start">업무일지 저장</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}
