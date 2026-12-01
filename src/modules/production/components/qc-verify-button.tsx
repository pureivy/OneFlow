"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { verifyQcRecordAction } from "../result-actions";

/** 품질 기록 확인(부서장). 부적합 기록은 조치 내용을 적어야 확인된다. */
export function QcVerifyButton({ id, label, valueText, isPass }: { id: number; label: string; valueText: string; isPass: boolean }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const fieldId = `qc-action-note-${id}`;
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-testid="qc-verify-open">
        확인
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="품질 기록 확인" description={`${label} · ${valueText} · ${isPass ? "적합" : "부적합"}`}>
        {open ? (
          <ActionForm
            action={verifyQcRecordAction}
            onSuccess={() => {
              setOpen(false);
              router.refresh();
            }}
          >
            {(errors) => (
              <>
                <input type="hidden" name="id" value={id} />
                <Field label="조치 내용" htmlFor={fieldId} required={!isPass} hint={isPass ? "적합 기록은 비워 둬도 됩니다." : "부적합 기록은 어떻게 조치했는지 적어야 확인됩니다."} error={errors?.actionNote}>
                  <Textarea id={fieldId} name="actionNote" maxLength={500} />
                </Field>
                <div>
                  <ActionSubmit pendingText="확인 중…">확인</ActionSubmit>
                </div>
              </>
            )}
          </ActionForm>
        ) : null}
      </Dialog>
    </>
  );
}
