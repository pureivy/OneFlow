"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { QcCheckType } from "@/db/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { dec } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { saveLaborRateAction, saveQcCheckAction, setQcCheckActiveAction } from "../result-actions";
import { QC_CHECK_TYPE_LABELS, qcRangeText } from "../result-labels";
import type { QcCheckRow } from "../result-queries";

const CHECK_TYPES: QcCheckType[] = ["range", "yes_no", "text"];

/** 표준 가공비 단가(원/시간). 지시를 완료할 때 "작업 분 × 단가 ÷ 60"으로 가공비를 계산한다. */
export function LaborRateForm({ rate }: { rate: string }) {
  const router = useRouter();
  return (
    <ActionForm action={saveLaborRateAction} onSuccess={() => router.refresh()}>
      {(errors) => (
        <>
          <Field label="표준 가공비 단가(원/시간)" htmlFor="laborRate" required hint="저장한 뒤 완료하는 지시부터 적용됩니다. 이미 완료한 지시의 원가는 바뀌지 않습니다." error={errors?.rate}>
            <Input id="laborRate" name="rate" inputMode="decimal" autoComplete="off" defaultValue={rate} />
          </Field>
          <div>
            <ActionSubmit>저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

function QcCheckForm({ check, items, onDone }: { check: QcCheckRow | null; items: { id: number; code: string; name: string }[]; onDone: () => void }) {
  const [checkType, setCheckType] = React.useState<QcCheckType>(check?.checkType ?? "range");
  const p = check ? `qc-${check.id}` : "qc-new";
  return (
    <ActionForm action={saveQcCheckAction} onSuccess={onDone} className="flex flex-col gap-3 rounded-lg border border-line bg-subtle p-3">
      {(errors) => (
        <>
          {check ? <input type="hidden" name="id" value={check.id} /> : null}
          <Field label="점검 항목 이름" htmlFor={`${p}-label`} required error={errors?.label}>
            <Input id={`${p}-label`} name="label" maxLength={100} defaultValue={check?.label ?? ""} />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="유형" htmlFor={`${p}-type`} required error={errors?.checkType}>
              <Select id={`${p}-type`} name="checkType" value={checkType} onChange={(e) => setCheckType(e.target.value as QcCheckType)}>
                {CHECK_TYPES.map((t) => (
                  <option key={t} value={t}>{QC_CHECK_TYPE_LABELS[t]}</option>
                ))}
              </Select>
            </Field>
            <Field label="품목" htmlFor={`${p}-item`} hint="비우면 모든 품목에 적용됩니다." error={errors?.itemId}>
              <Select id={`${p}-item`} name="itemId" defaultValue={check?.itemId ?? ""}>
                <option value="">전 품목 공통</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>{i.name} ({i.code})</option>
                ))}
              </Select>
            </Field>
          </div>
          {checkType === "range" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="최소값" htmlFor={`${p}-min`} error={errors?.minValue}>
                <Input id={`${p}-min`} name="minValue" inputMode="decimal" autoComplete="off" defaultValue={check?.minValue ? dec(check.minValue).toString() : ""} />
              </Field>
              <Field label="최대값" htmlFor={`${p}-max`} error={errors?.maxValue}>
                <Input id={`${p}-max`} name="maxValue" inputMode="decimal" autoComplete="off" defaultValue={check?.maxValue ? dec(check.maxValue).toString() : ""} />
              </Field>
              <Field label="단위" htmlFor={`${p}-unit`} error={errors?.unit}>
                <Input id={`${p}-unit`} name="unit" maxLength={20} defaultValue={check?.unit ?? ""} />
              </Field>
            </div>
          ) : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="순서" htmlFor={`${p}-sort`} error={errors?.sortOrder}>
              <Input id={`${p}-sort`} name="sortOrder" inputMode="numeric" autoComplete="off" defaultValue={check?.sortOrder ?? 0} />
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm text-ink">
              <input type="checkbox" name="isRequired" defaultChecked={check?.isRequired ?? false} className="size-4" />
              필수(기록해야 지시를 완료할 수 있음)
            </label>
          </div>
          <div className="flex gap-2">
            <ActionSubmit>저장</ActionSubmit>
            <Button variant="ghost" onClick={onDone}>닫기</Button>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** 품질 점검 항목 관리: 패드의 "품질 점검"에 나오는 항목. 삭제는 없고 사용 중지만 한다(지난 기록이 남는다). */
export function QcCheckManager({ checks, items }: { checks: QcCheckRow[]; items: { id: number; code: string; name: string }[] }) {
  const router = useRouter();
  const [editing, setEditing] = React.useState<number | "new" | null>(null);
  const done = () => {
    setEditing(null);
    router.refresh();
  };
  return (
    <div className="flex flex-col gap-3" data-testid="qc-check-manager">
      {checks.length === 0 ? <p className="text-sm text-muted">등록된 점검 항목이 없습니다.</p> : null}
      <ul className="flex flex-col divide-y divide-line">
        {checks.map((c) => (
          <li key={c.id} className="py-3 first:pt-0" data-testid="qc-check-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-medium break-words text-ink">
                  {c.label} {c.isRequired ? <Badge tone="primary">필수</Badge> : null} {c.isActive ? null : <Badge>사용 중지</Badge>}
                </p>
                <p className="text-xs text-muted">
                  {QC_CHECK_TYPE_LABELS[c.checkType]}
                  {c.checkType === "range" ? ` · ${qcRangeText(c)}` : ""} · {c.itemName ?? "전 품목 공통"}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => setEditing(editing === c.id ? null : c.id)}>수정</Button>
                <ActionForm action={setQcCheckActiveAction} onSuccess={() => router.refresh()} className="contents">
                  {() => (
                    <>
                      <input type="hidden" name="id" value={c.id} />
                      {c.isActive ? null : <input type="hidden" name="isActive" value="on" />}
                      <ActionSubmit size="sm" variant="ghost" pendingText="처리 중…">{c.isActive ? "사용 중지" : "다시 사용"}</ActionSubmit>
                    </>
                  )}
                </ActionForm>
              </div>
            </div>
            {editing === c.id ? <div className="mt-3"><QcCheckForm key={c.id} check={c} items={items} onDone={done} /></div> : null}
          </li>
        ))}
      </ul>
      {editing === "new" ? (
        <QcCheckForm check={null} items={items} onDone={done} />
      ) : (
        <div>
          <Button variant="secondary" onClick={() => setEditing("new")} data-testid="qc-check-new">점검 항목 추가</Button>
        </div>
      )}
    </div>
  );
}
