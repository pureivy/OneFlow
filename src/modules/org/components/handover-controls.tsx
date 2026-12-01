"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { ROLE_LABELS } from "@/lib/authz";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import {
  acknowledgeHandoverAction,
  assignPositionAction,
  cancelHandoverDraftAction,
  confirmHandoverAction,
  saveHandoverDraftAction,
} from "../position-actions";
import type { AssignableEmployee } from "../position-queries";

/** 직원 계정에 줄 수 있는 역할(validators 의 ACCOUNT_ROLES 와 같다. 클라이언트 번들에 스키마를 끌어오지 않으려고 따로 적는다) */
const ROLE_OPTIONS = ["staff", "manager", "ceo"] as const;

type Mode = "assign" | "draft" | "confirm";

export type HandoverControlsProps = {
  position: { id: number; name: string; isHead: boolean; departmentId: number; isActive: boolean };
  /** 현재 담당자(없으면 공석) */
  current: {
    assignmentId: number;
    employeeId: number;
    name: string;
    /** 배정 행 버전(updated_at epoch ms). 확정 폼이 "화면을 연 뒤 초안이 바뀌었는지" 확인하는 데 보낸다 */
    version: number;
    /** 인계 작성 중인가(handover_drafted_at). 메모·후임이 비어 있어도 true 일 수 있다 */
    hasDraft: boolean;
    draftNote: string | null;
    draftToEmployeeId: number | null;
  } | null;
  /** 담당자·후임으로 고를 수 있는 직원(퇴사자 제외) */
  employees: AssignableEmployee[];
  /** 담당자 지정·인계 확정 권한(자기 부서의 duty.edit, 부서장 직무는 user.manage 까지) */
  canEdit: boolean;
  /** 로그인한 사람이 현재 담당자 본인인가 */
  isHolder: boolean;
  /** 인계를 받고 아직 인수 확인을 하지 않았는가(본인일 때만 true) */
  needsAcknowledge: boolean;
  today: string;
};

function employeeLabel(e: AssignableEmployee): string {
  return `${e.name} (${e.employeeNo}${e.departmentName ? ` · ${e.departmentName}` : ""})`;
}

function RoleSelect({ id, name, label, defaultValue, error }: { id: string; name: string; label: string; defaultValue: string; error?: string[] }) {
  return (
    <Field label={label} htmlFor={id} required error={error} hint="로그인 계정이 없는 사람에게는 적용되지 않습니다.">
      <Select id={id} name={name} defaultValue={defaultValue}>
        {ROLE_OPTIONS.map((role) => (
          <option key={role} value={role}>{ROLE_LABELS[role]}</option>
        ))}
      </Select>
    </Field>
  );
}

/** 직무 상세의 담당자 버튼 묶음: 담당자 지정(공석) · 인계 작성(본인) · 담당자 변경(부서장) · 인수 확인(새 담당자). */
export function HandoverControls({ position, current, employees, canEdit, isHolder, needsAcknowledge, today }: HandoverControlsProps) {
  const [mode, setMode] = React.useState<Mode | null>(null);
  const [nonce, setNonce] = React.useState(0);
  const [handoverMode, setHandoverMode] = React.useState<"successor" | "vacant">("successor");
  // 패널을 연 순간의 초안(버전·메모·후임). 패널이 열려 있는 동안 화면이 자동으로 새로 고쳐져도(router.refresh)
  // 폼에 채워진 메모는 그대로이므로, 함께 보내는 버전도 연 순간의 것으로 붙잡아 둔다(서버가 그 사이 변경을 거부한다).
  const [opened, setOpened] = React.useState<{ version: number; note: string; toEmployeeId: number | null } | null>(null);
  const close = React.useCallback(() => setMode(null), []);
  const formId = React.useId();
  const open = (next: Mode) => {
    setNonce((n) => n + 1);
    setHandoverMode("successor");
    setOpened(current ? { version: current.version, note: current.draftNote ?? "", toEmployeeId: current.draftToEmployeeId } : null);
    setMode(next);
  };

  // 부서장 직무는 그 부서 소속 직원만 맡을 수 있다(service 도 같은 검사를 한다).
  const candidates = employees.filter(
    (e) => e.id !== current?.employeeId && (!position.isHead || e.departmentId === position.departmentId),
  );
  const draftCandidates = employees.filter((e) => e.id !== current?.employeeId);
  const hasDraft = current !== null && current.hasDraft;
  const draftSuccessorStillValid = opened?.toEmployeeId != null && candidates.some((e) => e.id === opened.toEmployeeId);

  const showAssign = current === null && canEdit && position.isActive;
  const showDraft = current !== null && isHolder;
  const showConfirm = current !== null && canEdit;
  if (!showAssign && !showDraft && !showConfirm && !needsAcknowledge) return null;

  const titles: Record<Mode, string> = { assign: "담당자 지정", draft: "인계 작성", confirm: "담당자 변경(인수인계)" };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" data-testid="handover-controls">
        {needsAcknowledge && current ? (
          <ActionForm action={acknowledgeHandoverAction} className="flex flex-col gap-2">
            {() => (
              <>
                <input type="hidden" name="assignmentId" value={current.assignmentId} />
                <ActionSubmit size="sm" pendingText="확인 중…">인수 확인</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
        {showAssign ? <Button size="sm" onClick={() => open("assign")}>담당자 지정</Button> : null}
        {showDraft ? (
          <Button size="sm" variant="secondary" onClick={() => open("draft")}>{hasDraft ? "인계 수정" : "인계 작성"}</Button>
        ) : null}
        {showConfirm ? <Button size="sm" onClick={() => open("confirm")}>담당자 변경</Button> : null}
      </div>

      <SidePanel open={mode !== null} onClose={close} title={mode ? titles[mode] : ""} description={position.name}>
        {mode === "assign" ? (
          <ActionForm key={nonce} action={assignPositionAction} onSuccess={close}>
            {(errors) => (
              <>
                <input type="hidden" name="positionId" value={position.id} />
                <Field label="담당자" htmlFor={`${formId}-assignee`} required error={errors?.employeeId}>
                  <Select id={`${formId}-assignee`} name="employeeId" defaultValue="">
                    <option value="">선택</option>
                    {candidates.map((e) => (
                      <option key={e.id} value={e.id}>{employeeLabel(e)}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="시작일" htmlFor={`${formId}-start`} required error={errors?.startedOn} hint="오늘 또는 지난 날짜. 이전 담당 기간과 겹치면 저장되지 않습니다.">
                  <Input id={`${formId}-start`} name="startedOn" type="date" defaultValue={today} max={today} className="w-48" />
                </Field>
                {position.isHead ? (
                  <RoleSelect id={`${formId}-in-role`} name="incomingRole" label="새 담당자의 역할" defaultValue="manager" error={errors?.incomingRole} />
                ) : null}
                <ActionSubmit className="self-start" pendingText="지정 중…">지정</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}

        {mode === "draft" && current ? (
          <div key={nonce} className="flex flex-col gap-4">
            <ActionForm action={saveHandoverDraftAction} onSuccess={close}>
              {(errors) => (
                <>
                  <input type="hidden" name="positionId" value={position.id} />
                  <p className="text-sm text-muted">저장해도 담당자는 바뀌지 않습니다. 부서장이 확정하면 그날 바로 바뀝니다.</p>
                  <Field label="후임" htmlFor={`${formId}-draft-to`} error={errors?.toEmployeeId}>
                    <Select id={`${formId}-draft-to`} name="toEmployeeId" defaultValue={current.draftToEmployeeId ?? ""}>
                      <option value="">후임 미정</option>
                      {draftCandidates.map((e) => (
                        <option key={e.id} value={e.id}>{employeeLabel(e)}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="인계 메모" htmlFor={`${formId}-draft-note`} error={errors?.note} hint="후임만 먼저 정해 두고 메모는 나중에 적어도 됩니다.">
                    <Textarea id={`${formId}-draft-note`} name="note" rows={8} maxLength={2000} defaultValue={current.draftNote ?? ""} />
                  </Field>
                  <ActionSubmit className="self-start">인계 저장</ActionSubmit>
                </>
              )}
            </ActionForm>
            {hasDraft ? (
              <ActionForm action={cancelHandoverDraftAction} onSuccess={close} className="flex flex-col items-start gap-2 border-t border-line pt-4">
                {() => (
                  <>
                    <input type="hidden" name="positionId" value={position.id} />
                    <ActionSubmit variant="secondary" pendingText="취소 중…">인계 작성 취소</ActionSubmit>
                  </>
                )}
              </ActionForm>
            ) : null}
          </div>
        ) : null}

        {mode === "confirm" && current && opened ? (
          <ActionForm key={nonce} action={confirmHandoverAction} onSuccess={close}>
            {(errors) => (
              <>
                <input type="hidden" name="positionId" value={position.id} />
                <input type="hidden" name="assignmentId" value={current.assignmentId} />
                <input type="hidden" name="assignmentVersion" value={opened.version} />
                <p className="text-sm text-muted">
                  현재 담당자 <span className="font-medium text-ink">{current.name}</span>. 확정하면 오늘({today})부터 바로 적용됩니다.
                  업무분장·매뉴얼·지난 이력은 직무에 그대로 남습니다.
                </p>
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1.5 text-sm font-medium text-ink">확정 방식</legend>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name="mode"
                      value="successor"
                      checked={handoverMode === "successor"}
                      onChange={() => setHandoverMode("successor")}
                      className="size-4 accent-primary"
                    />
                    후임 지정
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name="mode"
                      value="vacant"
                      checked={handoverMode === "vacant"}
                      onChange={() => setHandoverMode("vacant")}
                      className="size-4 accent-primary"
                    />
                    공석으로 두기
                  </label>
                </fieldset>
                {handoverMode === "successor" ? (
                  <Field label="후임" htmlFor={`${formId}-to`} required error={errors?.toEmployeeId}>
                    <Select id={`${formId}-to`} name="toEmployeeId" defaultValue={draftSuccessorStillValid ? (opened.toEmployeeId ?? "") : ""}>
                      <option value="">선택</option>
                      {candidates.map((e) => (
                        <option key={e.id} value={e.id}>{employeeLabel(e)}</option>
                      ))}
                    </Select>
                  </Field>
                ) : (
                  <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink">
                    공석인 동안 이 직무의 일은 {position.isHead ? "대표" : "부서장(없으면 대표)"}에게 넘어갑니다.
                  </p>
                )}
                <Field label="인계 메모" htmlFor={`${formId}-note`} error={errors?.note}>
                  <Textarea id={`${formId}-note`} name="note" rows={6} maxLength={2000} defaultValue={opened.note} />
                </Field>
                {position.isHead ? (
                  <>
                    <p className="text-sm text-muted">부서장 직무라서 두 사람의 역할(권한)을 함께 바꿉니다. 역할이 바뀐 사람은 다시 로그인해야 합니다.</p>
                    <RoleSelect id={`${formId}-out-role`} name="outgoingRole" label="전임자의 새 역할" defaultValue="staff" error={errors?.outgoingRole} />
                    {handoverMode === "successor" ? (
                      <RoleSelect id={`${formId}-in-role2`} name="incomingRole" label="후임자의 새 역할" defaultValue="manager" error={errors?.incomingRole} />
                    ) : null}
                  </>
                ) : null}
                <ActionSubmit className="self-start" pendingText="확정 중…">인계 확정</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
      </SidePanel>
    </>
  );
}
