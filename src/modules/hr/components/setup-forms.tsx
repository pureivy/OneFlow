"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import type { ActionResult } from "@/lib/action";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import {
  correctAttendanceAction,
  deleteAttendanceAction,
  deleteCompanyHolidayAction,
  deleteLeaveGrantAction,
  deleteWorkTermAction,
  grantLeaveAction,
  saveAttendanceSettingsAction,
  saveCompanyHolidayAction,
  saveWorkTermAction,
} from "../actions";
import { ATTENDANCE_KEY_LABELS, LEAVE_GRANT_KIND_LABELS, OVERTIME_RECOGNITION_LABELS, WEEKDAY_LABELS } from "../labels";
import type { EmployeeOption } from "./leave-forms";

type Action = (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;

function EmployeeSelect({ id, employees, error }: { id: string; employees: EmployeeOption[]; error?: string[] }) {
  return (
    <Field label="직원" htmlFor={id} required error={error}>
      <Select id={id} name="employeeId" defaultValue="">
        <option value="">선택</option>
        {employees.map((e) => (
          <option key={e.id} value={e.id}>{e.label}</option>
        ))}
      </Select>
    </Field>
  );
}

/** 확인 창을 거쳐 지운다. withReason 이면 사유를 받는다(감사 로그에 남는다). */
export function DeleteButton({ action, id, title, summary, withReason, testId }: { action: Action; id: number; title: string; summary: string; withReason?: boolean; testId: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid={testId} aria-label={`${summary} 삭제`}>
        삭제
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} description={summary}>
        <ActionForm action={action} onSuccess={() => setOpen(false)}>
          {(errors) => (
            <>
              <input type="hidden" name="id" value={id} />
              {withReason ? (
                <Field label="삭제 사유" htmlFor={`${testId}-reason-${id}`} required error={errors?.reason}>
                  <Input id={`${testId}-reason-${id}`} name="reason" maxLength={200} />
                </Field>
              ) : (
                <p className="text-sm text-ink">지울까요? 지운 내용은 감사 기록에 남습니다.</p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>닫기</Button>
                <ActionSubmit variant="danger" pendingText="삭제 중…" data-testid={`${testId}-confirm`}>삭제</ActionSubmit>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}

export const WorkTermDelete = (props: { id: number; summary: string }) => <DeleteButton action={deleteWorkTermAction} title="근무 형태 삭제" testId="term-delete" {...props} />;
export const HolidayDelete = (props: { id: number; summary: string }) => <DeleteButton action={deleteCompanyHolidayAction} title="회사 휴일 삭제" testId="holiday-delete" {...props} />;
export const GrantDelete = (props: { id: number; summary: string }) => <DeleteButton action={deleteLeaveGrantAction} title="연차 부여 삭제" testId="grant-delete" withReason {...props} />;
export const AttendanceDelete = (props: { id: number; summary: string }) => <DeleteButton action={deleteAttendanceAction} title="근태 기록 삭제" testId="attendance-delete" withReason {...props} />;

/** 근무 형태 등록. 같은 직원·적용 시작일로 다시 저장하면 그 행을 고친다. */
export function WorkTermForm({ employees, today }: { employees: EmployeeOption[]; today: string }) {
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={saveWorkTermAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {(errors) => (
        <>
          <EmployeeSelect id="term-employee" employees={employees} error={errors?.employeeId} />
          <Field label="적용 시작일" htmlFor="term-from" required error={errors?.effectiveFrom}>
            <Input id="term-from" name="effectiveFrom" type="date" defaultValue={today} />
          </Field>
          <Field label="시작 시각" htmlFor="term-start" required error={errors?.startTime}>
            <Input id="term-start" name="startTime" type="time" />
          </Field>
          <Field label="종료 시각" htmlFor="term-end" required error={errors?.endTime}>
            <Input id="term-end" name="endTime" type="time" />
          </Field>
          <Field label="휴게 시작" htmlFor="term-break-start" error={errors?.breakStart}>
            <Input id="term-break-start" name="breakStart" type="time" />
          </Field>
          <Field label="휴게 끝" htmlFor="term-break-end" error={errors?.breakEnd}>
            <Input id="term-break-end" name="breakEnd" type="time" />
          </Field>
          <Field label="주휴일" htmlFor="term-rest" required error={errors?.weeklyRestWeekday}>
            <Select id="term-rest" name="weeklyRestWeekday" defaultValue="">
              <option value="">선택</option>
              {WEEKDAY_LABELS.map((label, weekday) => (
                <option key={label} value={weekday}>{label}요일</option>
              ))}
            </Select>
          </Field>
          <Field label="메모" htmlFor="term-note" error={errors?.note}>
            <Input id="term-note" name="note" maxLength={200} />
          </Field>
          <fieldset className="sm:col-span-2 lg:col-span-4">
            <legend className="text-sm font-medium text-ink">근무 요일</legend>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-2">
              {WEEKDAY_LABELS.map((label, weekday) => (
                <label key={label} className="inline-flex items-center gap-1.5 text-sm text-ink">
                  <input type="checkbox" name={`w${weekday}`} className="size-4" data-testid={`term-w${weekday}`} />
                  {label}
                </label>
              ))}
            </div>
            {errors?.w1 ? <p className="mt-1 text-sm text-danger" role="alert">{errors.w1[0]}</p> : null}
          </fieldset>
          <div className="sm:col-span-2 lg:col-span-4">
            <ActionSubmit data-testid="term-save">근무 형태 저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function HolidayForm() {
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={saveCompanyHolidayAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_minmax(0,1fr)_8rem_auto] sm:items-end">
      {(errors) => (
        <>
          <Field label="날짜" htmlFor="holiday-on" required error={errors?.holidayOn}>
            <Input id="holiday-on" name="holidayOn" type="date" />
          </Field>
          <Field label="이름" htmlFor="holiday-name" required error={errors?.name}>
            <Input id="holiday-name" name="name" maxLength={50} />
          </Field>
          <Field label="유급·무급" htmlFor="holiday-paid" required error={errors?.isPaid}>
            <Select id="holiday-paid" name="isPaid" defaultValue="">
              <option value="">선택</option>
              <option value="paid">유급</option>
              <option value="unpaid">무급</option>
            </Select>
          </Field>
          <ActionSubmit data-testid="holiday-save">저장</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}

export function GrantForm({ employees, today }: { employees: EmployeeOption[]; today: string }) {
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={grantLeaveAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {(errors) => (
        <>
          <EmployeeSelect id="grant-employee" employees={employees} error={errors?.employeeId} />
          <Field label="구분" htmlFor="grant-kind" required error={errors?.kind}>
            <Select id="grant-kind" name="kind" defaultValue="grant">
              {Object.entries(LEAVE_GRANT_KIND_LABELS).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </Select>
          </Field>
          <Field label="일수" htmlFor="grant-days" required hint="소수 첫째 자리까지. 음수는 조정에서만." error={errors?.days}>
            <Input id="grant-days" name="days" inputMode="decimal" />
          </Field>
          <Field label="부여일" htmlFor="grant-on" required error={errors?.grantedOn}>
            <Input id="grant-on" name="grantedOn" type="date" defaultValue={today} />
          </Field>
          <Field label="만료일" htmlFor="grant-expires" hint="비우면 만료가 없습니다." error={errors?.expiresOn}>
            <Input id="grant-expires" name="expiresOn" type="date" />
          </Field>
          <Field label="메모(조정은 사유)" htmlFor="grant-note" error={errors?.note}>
            <Input id="grant-note" name="note" maxLength={200} />
          </Field>
          <div className="sm:col-span-2 lg:col-span-3">
            <ActionSubmit data-testid="grant-save">연차 부여</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** 정정(관리 담당): 그 직원·근무일의 기록을 만들거나 고친다. 사유 필수. 본인 기록은 서버가 거부한다. */
export function CorrectionForm({ employees, date }: { employees: EmployeeOption[]; date: string }) {
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={correctAttendanceAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {(errors) => (
        <>
          <EmployeeSelect id="fix-employee" employees={employees} error={errors?.employeeId} />
          <Field label="근무일" htmlFor="fix-date" required error={errors?.workDate}>
            <Input id="fix-date" name="workDate" type="date" defaultValue={date} />
          </Field>
          <Field label="출근 시각" htmlFor="fix-in" required error={errors?.inTime}>
            <Input id="fix-in" name="inTime" type="time" />
          </Field>
          <Field label="퇴근 시각" htmlFor="fix-out" hint="비우면 퇴근 없는 기록으로 둡니다." error={errors?.outTime}>
            <Input id="fix-out" name="outTime" type="time" />
          </Field>
          <label className="inline-flex items-center gap-1.5 text-sm text-ink">
            <input type="checkbox" name="outNextDay" className="size-4" />
            다음 날 퇴근
          </label>
          <Field label="휴게(분)" htmlFor="fix-break" hint="비우면 근무 형태의 휴게 시간대로 계산합니다." error={errors?.breakMinutes}>
            <Input id="fix-break" name="breakMinutes" inputMode="numeric" />
          </Field>
          <Field label="메모" htmlFor="fix-note" hint="감사 기록에 남지 않습니다." error={errors?.note}>
            <Input id="fix-note" name="note" maxLength={200} />
          </Field>
          <Field label="정정 사유" htmlFor="fix-reason" required hint="감사 기록에 남습니다." error={errors?.reason}>
            <Input id="fix-reason" name="reason" maxLength={200} />
          </Field>
          <div className="sm:col-span-2 lg:col-span-4">
            <ActionSubmit data-testid="fix-save">정정 저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export type SettingsFormValues = {
  startOn: string;
  dailyMinutes: string;
  dailySource: string;
  dailyBaseYear: string;
  weeklyMinutes: string;
  weeklySource: string;
  weeklyBaseYear: string;
  nightStart: string;
  nightEnd: string;
  nightSource: string;
  nightBaseYear: string;
  overtimeRecognition: string;
  overtimeUnit: string;
  lateGrace: string;
  maxShiftHours: string;
};

function LegalRow({ title, children, prefix, values, errors }: { title: string; children: React.ReactNode; prefix: "daily" | "weekly" | "night"; values: SettingsFormValues; errors: Record<string, string[]> | undefined }) {
  return (
    <fieldset className="grid grid-cols-1 gap-3 rounded-md border border-line p-3 sm:grid-cols-2 lg:grid-cols-4">
      <legend className="px-1 text-sm font-semibold text-ink">{title}</legend>
      {children}
      <Field label="출처" htmlFor={`set-${prefix}-source`} hint="법 조문, 노무사 확인일 등" error={errors?.[`${prefix}Source`]}>
        <Input id={`set-${prefix}-source`} name={`${prefix}Source`} maxLength={200} defaultValue={values[`${prefix}Source`]} />
      </Field>
      <Field label="기준연도" htmlFor={`set-${prefix}-year`} error={errors?.[`${prefix}BaseYear`]}>
        <Input id={`set-${prefix}-year`} name={`${prefix}BaseYear`} inputMode="numeric" maxLength={4} defaultValue={values[`${prefix}BaseYear`]} />
      </Field>
    </fieldset>
  );
}

/**
 * 근태 설정(관리 부서장). 칸을 비우고 저장하면 그 설정을 지운다. **기본값·예시 숫자를 넣어 두지 않는다** —
 * 법정 근거 값은 노무사 확인 뒤 출처·기준연도와 함께 직접 넣는다.
 */
export function AttendanceSettingsForm({ values }: { values: SettingsFormValues }) {
  return (
    <ActionForm action={saveAttendanceSettingsAction} className="flex flex-col gap-4">
      {(errors) => (
        <>
          <LegalRow title={ATTENDANCE_KEY_LABELS.dailyStatutory} prefix="daily" values={values} errors={errors}>
            <Field label="분" htmlFor="set-daily" error={errors?.dailyMinutes} className="lg:col-span-2">
              <Input id="set-daily" name="dailyMinutes" inputMode="numeric" defaultValue={values.dailyMinutes} />
            </Field>
          </LegalRow>
          <LegalRow title={ATTENDANCE_KEY_LABELS.weeklyStatutory} prefix="weekly" values={values} errors={errors}>
            <Field label="분" htmlFor="set-weekly" error={errors?.weeklyMinutes} className="lg:col-span-2">
              <Input id="set-weekly" name="weeklyMinutes" inputMode="numeric" defaultValue={values.weeklyMinutes} />
            </Field>
          </LegalRow>
          <LegalRow title={ATTENDANCE_KEY_LABELS.nightWindow} prefix="night" values={values} errors={errors}>
            <Field label="시작" htmlFor="set-night-start" error={errors?.nightStart}>
              <Input id="set-night-start" name="nightStart" type="time" defaultValue={values.nightStart} />
            </Field>
            <Field label="끝" htmlFor="set-night-end" error={errors?.nightEnd}>
              <Input id="set-night-end" name="nightEnd" type="time" defaultValue={values.nightEnd} />
            </Field>
          </LegalRow>
          <fieldset className="grid grid-cols-1 gap-3 rounded-md border border-line p-3 sm:grid-cols-2 lg:grid-cols-3">
            <legend className="px-1 text-sm font-semibold text-ink">회사가 정하는 값</legend>
            <Field label={ATTENDANCE_KEY_LABELS.startOn} htmlFor="set-start-on" hint="이 날 전은 결근·누락을 판정하지 않습니다." error={errors?.startOn}>
              <Input id="set-start-on" name="startOn" type="date" defaultValue={values.startOn} />
            </Field>
            <Field label={ATTENDANCE_KEY_LABELS.overtimeRecognition} htmlFor="set-recognition" error={errors?.overtimeRecognition}>
              <Select id="set-recognition" name="overtimeRecognition" defaultValue={values.overtimeRecognition}>
                <option value="">선택</option>
                {Object.entries(OVERTIME_RECOGNITION_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </Select>
            </Field>
            <Field label={`${ATTENDANCE_KEY_LABELS.overtimeUnit}(분)`} htmlFor="set-unit" hint="소정 종료 뒤의 근무를 이 단위로 내림합니다." error={errors?.overtimeUnit}>
              <Input id="set-unit" name="overtimeUnit" inputMode="numeric" defaultValue={values.overtimeUnit} />
            </Field>
            <Field label={ATTENDANCE_KEY_LABELS.lateGrace} htmlFor="set-grace" error={errors?.lateGrace}>
              <Input id="set-grace" name="lateGrace" inputMode="numeric" defaultValue={values.lateGrace} />
            </Field>
            <Field label={`${ATTENDANCE_KEY_LABELS.maxShiftHours}(시간)`} htmlFor="set-max-shift" hint="이 시간을 넘긴 열린 기록은 퇴근 누락으로 봅니다." error={errors?.maxShiftHours}>
              <Input id="set-max-shift" name="maxShiftHours" inputMode="numeric" defaultValue={values.maxShiftHours} />
            </Field>
          </fieldset>
          <div>
            <ActionSubmit data-testid="settings-save">근태 설정 저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}
