"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { cancelProductionResultAction } from "../result-actions";

/** 생산 실적 취소(작업 중인 지시). 재고를 되돌리고 실적은 "취소됨"으로 남는다. 맞는 수량은 패드에서 다시 입력한다. */
export function ResultCancelButton({ id, summary }: { id: number; summary: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const fieldId = `result-cancel-reason-${id}`;
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-testid="result-cancel-open">
        취소
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="실적 취소" description={`${summary}. 투입 자재는 원래 LOT 으로, 양품은 생산 LOT 에서 빠집니다. 맞는 수량은 패드에서 다시 입력합니다.`}>
        {open ? (
          <ActionForm
            action={cancelProductionResultAction}
            onSuccess={() => {
              setOpen(false);
              router.refresh();
            }}
          >
            {(errors) => (
              <>
                <input type="hidden" name="id" value={id} />
                <Field label="취소 사유" htmlFor={fieldId} required error={errors?.reason}>
                  <Textarea id={fieldId} name="reason" maxLength={200} />
                </Field>
                <div>
                  <ActionSubmit pendingText="취소 중…" variant="danger">
                    실적 취소
                  </ActionSubmit>
                </div>
              </>
            )}
          </ActionForm>
        ) : null}
      </Dialog>
    </>
  );
}
