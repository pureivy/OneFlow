"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection } from "@/modules/master/components/master-parts";
import { saveManualAction, setManualActiveAction, type SavedManual } from "../actions";
import { MANUAL_CONTENT_MAX } from "../validators";

type Owner = { positionId: number } | { departmentId: number };

export type EditableManual = { id: number; title: string; category: string | null; content: string; isActive: boolean; versionNo: number };

/**
 * 매뉴얼 작성·개정 버튼 + 옆 패널.
 * - manual 이 없으면 owner(직무 또는 부서)에 새 매뉴얼을 만들고 그 매뉴얼 화면으로 간다.
 * - manual 이 있으면 개정한다. 내용이 바뀌면 새 버전이 쌓이고, 이전 버전은 그대로 남는다.
 */
export function ManualEditor({ owner, manual, label, ownerName }: { owner?: Owner; manual?: EditableManual; label: string; ownerName: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [nonce, setNonce] = React.useState(0);
  const close = React.useCallback(() => setOpen(false), []);
  const formId = React.useId();
  const isNew = manual === undefined;
  const onSaved = React.useCallback(
    (result: { data?: SavedManual }) => {
      setOpen(false);
      if (isNew && result.data) router.push(`/duties/manuals/${result.data.manualId}`);
      // 개정한 뒤에는 이전 버전을 보고 있었더라도 현재 버전으로 돌아간다.
      else if (!isNew && result.data) router.replace(`/duties/manuals/${result.data.manualId}`);
    },
    [isNew, router],
  );

  return (
    <>
      <Button
        variant={isNew ? "secondary" : "primary"}
        size="sm"
        onClick={() => {
          setNonce((n) => n + 1);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <SidePanel open={open} onClose={close} wide title={isNew ? "매뉴얼 작성" : "매뉴얼 개정"} description={ownerName}>
        {open ? (
          <React.Fragment key={nonce}>
            <ActionForm<SavedManual> action={saveManualAction} onSuccess={onSaved}>
              {(errors) => (
                <>
                  {manual ? <input type="hidden" name="id" value={manual.id} /> : null}
                  {isNew && owner && "positionId" in owner ? <input type="hidden" name="positionId" value={owner.positionId} /> : null}
                  {isNew && owner && "departmentId" in owner ? <input type="hidden" name="departmentId" value={owner.departmentId} /> : null}
                  <Field label="제목" htmlFor={`${formId}-title`} required error={errors?.title}>
                    <Input id={`${formId}-title`} name="title" defaultValue={manual?.title ?? ""} maxLength={100} />
                  </Field>
                  <Field label="분류" htmlFor={`${formId}-category`} error={errors?.category}>
                    <Input id={`${formId}-category`} name="category" defaultValue={manual?.category ?? ""} maxLength={50} />
                  </Field>
                  <Field
                    label="내용"
                    htmlFor={`${formId}-content`}
                    required
                    error={errors?.content}
                    hint={isNew ? undefined : `현재 ${manual.versionNo}판. 내용을 바꿔 저장하면 ${manual.versionNo + 1}판이 되고 이전 판은 남습니다.`}
                  >
                    <Textarea id={`${formId}-content`} name="content" rows={16} maxLength={MANUAL_CONTENT_MAX} defaultValue={manual?.content ?? ""} />
                  </Field>
                  <Field label={isNew ? "작성 메모" : "개정 사유"} htmlFor={`${formId}-note`} error={errors?.changeNote}>
                    <Input id={`${formId}-note`} name="changeNote" maxLength={200} />
                  </Field>
                  <ActionSubmit className="self-start">{isNew ? "작성" : "개정 저장"}</ActionSubmit>
                </>
              )}
            </ActionForm>
            {manual ? (
              <PanelSection
                title={manual.isActive ? "보관" : "다시 사용"}
                description={manual.isActive ? "목록에서 숨깁니다. 내용과 버전 이력은 지워지지 않습니다." : "목록에 다시 보이게 합니다."}
              >
                <ActionForm action={setManualActiveAction} onSuccess={close} className="flex flex-col items-start gap-3">
                  {() => (
                    <>
                      <input type="hidden" name="id" value={manual.id} />
                      <input type="hidden" name="isActive" value={manual.isActive ? "false" : "true"} />
                      <ActionSubmit variant={manual.isActive ? "danger" : "secondary"} pendingText="처리 중…">
                        {manual.isActive ? "매뉴얼 보관" : "다시 사용"}
                      </ActionSubmit>
                    </>
                  )}
                </ActionForm>
              </PanelSection>
            ) : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
