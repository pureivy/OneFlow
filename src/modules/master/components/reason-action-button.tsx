"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import type { ActionResult } from "@/lib/action";
import { ActionForm, ActionSubmit } from "./action-form";

/**
 * 사유를 받아 Server Action 하나를 부르는 버튼 + 대화상자(입고 취소·단가 정정 등, 2026-12-04).
 * `hidden`은 폼에 숨겨 보낼 값, `amountField`를 주면 사유 위에 숫자 칸 하나를 더한다. 성공하면 닫고 화면을 새로 그린다.
 */
export function ReasonActionButton({
  action,
  hidden,
  label,
  title,
  description,
  submitLabel,
  pendingText = "처리 중…",
  danger = false,
  amountField,
  testId,
}: {
  action: (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;
  hidden: Record<string, string | number>;
  label: string;
  title: string;
  description: string;
  submitLabel: string;
  pendingText?: string;
  danger?: boolean;
  amountField?: { name: string; label: string; defaultValue?: string };
  testId?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-testid={testId}>
        {label}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} description={description}>
        {open ? (
          <ActionForm
            action={action}
            onSuccess={() => {
              setOpen(false);
              router.refresh();
            }}
          >
            {(errors) => (
              <>
                {Object.entries(hidden).map(([name, value]) => (
                  <input key={name} type="hidden" name={name} value={value} />
                ))}
                {amountField ? (
                  <Field label={amountField.label} htmlFor={`${id}-amount`} required error={errors?.[amountField.name]}>
                    <Input id={`${id}-amount`} name={amountField.name} inputMode="decimal" defaultValue={amountField.defaultValue} />
                  </Field>
                ) : null}
                <Field label="사유" htmlFor={`${id}-reason`} required error={errors?.reason}>
                  <Textarea id={`${id}-reason`} name="reason" maxLength={200} />
                </Field>
                <div>
                  <ActionSubmit pendingText={pendingText} variant={danger ? "danger" : "primary"}>
                    {submitLabel}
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
