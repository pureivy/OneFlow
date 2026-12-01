"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { ActiveToggle, CheckField } from "@/modules/master/components/master-parts";
import { describeRecurrence } from "../recurrence";
import { saveRecurringTemplateAction, setRecurringTemplateActiveAction } from "../task-actions";
import type { RecurringTemplateRow } from "../task-queries";
import { TASK_TEXT_MAX, TASK_TITLE_MAX } from "../task-validators";

const WEEKDAYS = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];

/** 직무 상세의 정기업무 탭. canEdit 이면 추가·수정·사용 중지가 보인다. */
export function RecurringTemplates({
  positionId,
  templates,
  manuals,
  canEdit,
  today,
}: {
  positionId: number;
  templates: RecurringTemplateRow[];
  manuals: { id: number; title: string }[];
  canEdit: boolean;
  today: string;
}) {
  const [panel, setPanel] = React.useState<{ id: number | null; nonce: number } | null>(null);
  const close = React.useCallback(() => setPanel(null), []);
  const selected = panel && panel.id !== null ? (templates.find((t) => t.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);
  const openPanel = (id: number | null) => setPanel((p) => ({ id, nonce: (p?.nonce ?? 0) + 1 }));

  return (
    <>
      {templates.length === 0 ? (
        <p className="text-sm text-muted" data-testid="recurring-empty">등록된 정기업무가 없습니다.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line" data-testid="recurring-list">
          {templates.map((t) => (
            <li key={t.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium break-words text-ink">
                  {t.title}
                  <Badge tone="primary" className="ml-2">{describeRecurrence(t)}</Badge>
                  {t.isActive ? null : <Badge className="ml-2">사용 안 함</Badge>}
                </p>
                {t.description ? <p className="mt-0.5 text-sm break-words whitespace-pre-wrap text-muted">{t.description}</p> : null}
                <p className="mt-0.5 text-xs text-muted">
                  {t.startOn}부터{t.endOn ? ` ${t.endOn}까지` : ""}
                  {t.manualId !== null && t.manualTitle ? (
                    <>
                      {" · "}
                      <Link href={`/duties/manuals/${t.manualId}`} className="text-primary underline underline-offset-2">{t.manualTitle}</Link>
                    </>
                  ) : null}
                </p>
              </div>
              {canEdit ? (
                <Button variant="ghost" size="sm" className="shrink-0" onClick={() => openPanel(t.id)} aria-label={`${t.title} 수정`}>
                  수정
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => openPanel(null)}>정기업무 추가</Button>
      ) : null}

      <SidePanel open={open} onClose={close} title={selected ? "정기업무 수정" : "정기업무 추가"}>
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <TemplateForm positionId={positionId} template={selected} manuals={manuals} today={today} onDone={close} />
            {selected ? (
              <ActiveToggle id={selected.id} isActive={selected.isActive} action={setRecurringTemplateActiveAction} onDone={close} />
            ) : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}

function TemplateForm({
  positionId,
  template,
  manuals,
  today,
  onDone,
}: {
  positionId: number;
  template: RecurringTemplateRow | null;
  manuals: { id: number; title: string }[];
  today: string;
  onDone: () => void;
}) {
  const id = React.useId();
  const [frequency, setFrequency] = React.useState<"daily" | "weekly" | "monthly">(template?.frequency ?? "daily");
  return (
    <ActionForm action={saveRecurringTemplateAction} onSuccess={onDone}>
      {(errors) => (
        <>
          {template ? <input type="hidden" name="id" value={template.id} /> : null}
          <input type="hidden" name="positionId" value={positionId} />
          <Field label="정기업무 이름" htmlFor={`${id}-title`} required error={errors?.title}>
            <Input id={`${id}-title`} name="title" defaultValue={template?.title ?? ""} maxLength={TASK_TITLE_MAX} />
          </Field>
          <Field label="설명" htmlFor={`${id}-desc`} error={errors?.description}>
            <Textarea id={`${id}-desc`} name="description" rows={3} maxLength={TASK_TEXT_MAX} defaultValue={template?.description ?? ""} />
          </Field>
          <Field label="주기" htmlFor={`${id}-freq`} required error={errors?.frequency}>
            <Select id={`${id}-freq`} name="frequency" value={frequency} onChange={(event) => setFrequency(event.target.value as typeof frequency)}>
              <option value="daily">매일</option>
              <option value="weekly">매주</option>
              <option value="monthly">매월</option>
            </Select>
          </Field>
          {frequency === "daily" ? <CheckField name="skipWeekends" label="토·일은 건너뛰기" defaultChecked={template?.skipWeekends ?? false} /> : null}
          {frequency === "weekly" ? (
            <Field label="요일" htmlFor={`${id}-weekday`} required error={errors?.weekday}>
              <Select id={`${id}-weekday`} name="weekday" defaultValue={template?.weekday ?? 1}>
                {WEEKDAYS.map((label, value) => (
                  <option key={label} value={value}>{label}</option>
                ))}
              </Select>
            </Field>
          ) : null}
          {frequency === "monthly" ? (
            <Field label="일자" htmlFor={`${id}-monthday`} required hint="그 달에 없는 날(예: 31일)은 그 달의 말일에 생깁니다." error={errors?.monthDay}>
              <Input id={`${id}-monthday`} name="monthDay" inputMode="numeric" defaultValue={template?.monthDay ?? 1} className="w-28" />
            </Field>
          ) : null}
          {manuals.length > 0 ? (
            <Field label="볼 매뉴얼" htmlFor={`${id}-manual`} error={errors?.manualId}>
              <Select id={`${id}-manual`} name="manualId" defaultValue={template?.manualId ?? ""}>
                <option value="">연결 안 함</option>
                {manuals.map((m) => (
                  <option key={m.id} value={m.id}>{m.title}</option>
                ))}
              </Select>
            </Field>
          ) : null}
          {template ? (
            <p className="text-sm text-muted">시작일 {template.startOn}. 이미 만들어진 업무는 그대로 두고, 앞으로 생기는 업무부터 바뀝니다.</p>
          ) : (
            <Field label="시작일" htmlFor={`${id}-start`} hint="오늘 이후. 비우면 오늘부터입니다." error={errors?.startOn}>
              <Input id={`${id}-start`} name="startOn" type="date" min={today} defaultValue={today} className="w-44" />
            </Field>
          )}
          <Field label="종료일" htmlFor={`${id}-end`} hint="비우면 계속 생깁니다." error={errors?.endOn}>
            <Input id={`${id}-end`} name="endOn" type="date" defaultValue={template?.endOn ?? ""} className="w-44" />
          </Field>
          <ActionSubmit className="self-start">저장</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}
