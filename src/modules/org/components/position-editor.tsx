"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { ActiveToggle, CheckField } from "@/modules/master/components/master-parts";
import { savePositionAction, setPositionActiveAction } from "../position-actions";

export type EditablePosition = {
  id: number;
  code: string;
  name: string;
  summary: string | null;
  isHead: boolean;
  isActive: boolean;
  sortOrder: number;
  /** 담당자가 있으면 부서장 여부를 바꾸거나 사용 중지할 수 없다 */
  hasHolder: boolean;
};

/**
 * 직무 추가·수정 버튼 + 옆 패널. position 이 없으면 그 부서에 새 직무를 만든다.
 * 권한이 있는 사람에게만 렌더한다(서버에서 canForDepartment 로 정한다).
 */
export function PositionEditor({
  departmentId,
  departmentName,
  position,
  label,
}: {
  departmentId: number;
  departmentName: string;
  position?: EditablePosition;
  label: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [nonce, setNonce] = React.useState(0);
  const close = React.useCallback(() => setOpen(false), []);
  const formId = React.useId();

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          setNonce((n) => n + 1);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <SidePanel open={open} onClose={close} title={position ? "직무 수정" : "직무 추가"} description={departmentName}>
        {open ? (
          <React.Fragment key={nonce}>
            <ActionForm action={savePositionAction} onSuccess={close}>
              {(errors) => (
                <>
                  {position ? <input type="hidden" name="id" value={position.id} /> : null}
                  <input type="hidden" name="departmentId" value={departmentId} />
                  <Field label="직무 코드" htmlFor={`${formId}-code`} required error={errors?.code}>
                    <Input id={`${formId}-code`} name="code" defaultValue={position?.code ?? ""} maxLength={30} autoCapitalize="characters" />
                  </Field>
                  <Field label="직무명" htmlFor={`${formId}-name`} required error={errors?.name}>
                    <Input id={`${formId}-name`} name="name" defaultValue={position?.name ?? ""} maxLength={50} />
                  </Field>
                  <Field label="직무 설명" htmlFor={`${formId}-summary`} error={errors?.summary}>
                    <Textarea id={`${formId}-summary`} name="summary" rows={3} maxLength={500} defaultValue={position?.summary ?? ""} />
                  </Field>
                  <Field label="정렬 순서" htmlFor={`${formId}-sort`} error={errors?.sortOrder}>
                    <Input id={`${formId}-sort`} name="sortOrder" inputMode="numeric" defaultValue={position?.sortOrder ?? 0} className="w-28" />
                  </Field>
                  {position?.hasHolder ? (
                    <>
                      {position.isHead ? <input type="hidden" name="isHead" value="on" /> : null}
                      <p className="text-sm text-muted">
                        {position.isHead ? "부서장 직무입니다. " : ""}담당자가 있는 동안에는 부서장 직무 여부를 바꿀 수 없습니다.
                      </p>
                    </>
                  ) : (
                    <CheckField
                      name="isHead"
                      label="부서장 직무"
                      defaultChecked={position?.isHead ?? false}
                      hint="부서에 하나만 둘 수 있습니다. 공석인 직무의 일은 부서장 직무의 담당자에게 넘어갑니다."
                    />
                  )}
                  <ActionSubmit className="self-start">저장</ActionSubmit>
                </>
              )}
            </ActionForm>
            {position && !(position.isActive && position.hasHolder) ? (
              <ActiveToggle id={position.id} isActive={position.isActive} action={setPositionActiveAction} onDone={close} />
            ) : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
