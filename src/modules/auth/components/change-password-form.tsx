"use client";

import { useActionState, useEffect, useRef } from "react";
import { FormMessage } from "@/components/ui/form-message";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { changePasswordAction } from "../actions";
import { PASSWORD_MIN_LENGTH } from "../validators";

export function ChangePasswordForm({ submitLabel = "비밀번호 변경" }: { submitLabel?: string }) {
  const [state, formAction] = useActionState(changePasswordAction, null);
  const formRef = useRef<HTMLFormElement>(null);
  const fieldErrors = state && !state.ok ? state.fieldErrors : undefined;

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-4">
      <Field label="현재 비밀번호" htmlFor="currentPassword" error={fieldErrors?.currentPassword}>
        <Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
      </Field>
      <Field
        label="새 비밀번호"
        htmlFor="newPassword"
        hint={`${PASSWORD_MIN_LENGTH}자 이상`}
        error={fieldErrors?.newPassword}
      >
        <Input id="newPassword" name="newPassword" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />
      </Field>
      <Field label="새 비밀번호 확인" htmlFor="confirmPassword" error={fieldErrors?.confirmPassword}>
        <Input id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" required />
      </Field>
      <FormMessage state={state} />
      <SubmitButton pendingText="변경 중…" className="self-start">
        {submitLabel}
      </SubmitButton>
    </form>
  );
}
