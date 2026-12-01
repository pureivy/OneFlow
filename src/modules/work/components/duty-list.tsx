"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { ActiveToggle } from "@/modules/master/components/master-parts";
import { savePositionDutyAction, setPositionDutyActiveAction } from "../actions";
import type { PositionDutyRow } from "../queries";

/** 직무 상세의 업무분장 목록. canEdit 이면 추가·수정·사용 중지 버튼이 보인다. */
export function DutyList({ positionId, duties, canEdit }: { positionId: number; duties: PositionDutyRow[]; canEdit: boolean }) {
  const [panel, setPanel] = React.useState<{ id: number | null; nonce: number } | null>(null);
  const close = React.useCallback(() => setPanel(null), []);
  const formId = React.useId();
  const selected = panel && panel.id !== null ? (duties.find((d) => d.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);
  const openPanel = (id: number | null) => setPanel((p) => ({ id, nonce: (p?.nonce ?? 0) + 1 }));

  return (
    <>
      {duties.length === 0 ? (
        <p className="text-sm text-muted" data-testid="duty-empty">등록된 업무분장 항목이 없습니다.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line" data-testid="duty-list">
          {duties.map((d) => (
            <li key={d.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium break-words text-ink">
                  {d.title}
                  {d.isActive ? null : <Badge className="ml-2">사용 안 함</Badge>}
                </p>
                {d.description ? <p className="mt-0.5 text-sm break-words whitespace-pre-wrap text-muted">{d.description}</p> : null}
              </div>
              {canEdit ? (
                <Button variant="ghost" size="sm" className="shrink-0" onClick={() => openPanel(d.id)} aria-label={`${d.title} 수정`}>
                  수정
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => openPanel(null)}>업무분장 추가</Button>
      ) : null}

      <SidePanel open={open} onClose={close} title={selected ? "업무분장 수정" : "업무분장 추가"}>
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={savePositionDutyAction} onSuccess={close}>
              {(errors) => (
                <>
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <input type="hidden" name="positionId" value={positionId} />
                  <Field label="업무분장 항목" htmlFor={`${formId}-title`} required error={errors?.title}>
                    <Input id={`${formId}-title`} name="title" defaultValue={selected?.title ?? ""} maxLength={100} />
                  </Field>
                  <Field label="설명" htmlFor={`${formId}-desc`} error={errors?.description}>
                    <Textarea id={`${formId}-desc`} name="description" rows={4} maxLength={1000} defaultValue={selected?.description ?? ""} />
                  </Field>
                  <Field label="정렬 순서" htmlFor={`${formId}-sort`} error={errors?.sortOrder}>
                    <Input id={`${formId}-sort`} name="sortOrder" inputMode="numeric" defaultValue={selected?.sortOrder ?? 0} className="w-28" />
                  </Field>
                  <ActionSubmit className="self-start">저장</ActionSubmit>
                </>
              )}
            </ActionForm>
            {selected ? <ActiveToggle id={selected.id} isActive={selected.isActive} action={setPositionDutyActiveAction} onDone={close} /> : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
