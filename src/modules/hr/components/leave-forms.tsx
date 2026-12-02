"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { ActionForm, ActionSubmit, type FieldErrors } from "@/modules/master/components/action-form";
import { cancelLeaveAction, decideLeaveAction, registerLeaveAction, requestLeaveAction } from "../actions";
import { LEAVE_REASON_HINT, LEAVE_TYPE_LABELS, LEAVE_UNIT_LABELS } from "../labels";

export type EmployeeOption = { id: number; label: string };

function LeaveFields({ prefix, errors, today }: { prefix: string; errors: FieldErrors; today: string }) {
  const [unit, setUnit] = React.useState("full");
  return (
    <>
      <Field label="휴가 유형" htmlFor={`${prefix}-type`} error={errors?.leaveType}>
        <Select id={`${prefix}-type`} name="leaveType" defaultValue="annual">
          {Object.entries(LEAVE_TYPE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
      </Field>
      <Field label="종일·반차" htmlFor={`${prefix}-unit`} error={errors?.unit}>
        <Select id={`${prefix}-unit`} name="unit" value={unit} onChange={(e) => setUnit(e.target.value)}>
          {Object.entries(LEAVE_UNIT_LABELS).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
      </Field>
      <Field label={unit === "full" ? "시작일" : "날짜"} htmlFor={`${prefix}-start`} required error={errors?.startOn}>
        <Input id={`${prefix}-start`} name="startOn" type="date" defaultValue={today} />
      </Field>
      {unit === "full" ? (
        <Field label="종료일" htmlFor={`${prefix}-end`} hint="비우면 하루입니다." error={errors?.endOn}>
          <Input id={`${prefix}-end`} name="endOn" type="date" />
        </Field>
      ) : null}
      <Field label="사유" htmlFor={`${prefix}-reason`} hint={LEAVE_REASON_HINT} error={errors?.reason} className="sm:col-span-2">
        <Input id={`${prefix}-reason`} name="reason" maxLength={200} />
      </Field>
    </>
  );
}

/** 본인 휴가 신청(승인 대기로 올라간다) */
export function LeaveRequestForm({ today }: { today: string }) {
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={requestLeaveAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {(errors) => (
        <>
          <LeaveFields prefix="leave-req" errors={errors} today={today} />
          <div className="sm:col-span-2">
            <ActionSubmit pendingText="신청 중…" data-testid="leave-request-submit">휴가 신청</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** 대리 등록(바로 승인 상태). 계정이 없는 현장 직원의 휴가는 이 길로 넣는다. */
export function LeaveRegisterForm({ today, employees }: { today: string; employees: EmployeeOption[] }) {
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={registerLeaveAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {(errors) => (
        <>
          <Field label="직원" htmlFor="leave-reg-employee" required error={errors?.employeeId} className="sm:col-span-2">
            <Select id="leave-reg-employee" name="employeeId" defaultValue="">
              <option value="">선택</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>{e.label}</option>
              ))}
            </Select>
          </Field>
          <LeaveFields prefix="leave-reg" errors={errors} today={today} />
          <div className="sm:col-span-2">
            <ActionSubmit pendingText="등록 중…" data-testid="leave-register-submit">휴가 등록</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** 승인 · 반려(반려는 사유 필수) */
export function LeaveDecideButtons({ id, summary }: { id: number; summary: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ActionForm action={decideLeaveAction} className="flex flex-col gap-1">
        {() => (
          <>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="decision" value="approve" />
            <ActionSubmit size="sm" pendingText="승인 중…" data-testid="leave-approve">승인</ActionSubmit>
          </>
        )}
      </ActionForm>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)} data-testid="leave-reject">
        반려
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="휴가 반려" description={summary}>
        <ActionForm action={decideLeaveAction} onSuccess={() => setOpen(false)}>
          {(errors) => (
            <>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="decision" value="reject" />
              <Field label="반려 사유" htmlFor={`leave-reject-note-${id}`} required hint="신청한 본인과 승인 권한자만 볼 수 있습니다." error={errors?.note}>
                <Input id={`leave-reject-note-${id}`} name="note" maxLength={200} />
              </Field>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>닫기</Button>
                <ActionSubmit variant="danger" pendingText="반려 중…" data-testid="leave-reject-confirm">반려</ActionSubmit>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </div>
  );
}

export function LeaveCancelButton({ id, summary }: { id: number; summary: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid="leave-cancel">
        취소
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="휴가 취소" description={summary}>
        <ActionForm action={cancelLeaveAction} onSuccess={() => setOpen(false)}>
          {() => (
            <>
              <input type="hidden" name="id" value={id} />
              <p className="text-sm text-ink">이 휴가를 취소할까요? 취소한 휴가는 되살릴 수 없습니다(다시 신청합니다).</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>닫기</Button>
                <ActionSubmit variant="danger" pendingText="취소 중…" data-testid="leave-cancel-confirm">휴가 취소</ActionSubmit>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}
