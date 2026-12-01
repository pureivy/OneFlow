"use client";

import { useActionState } from "react";
import { FormMessage } from "@/components/ui/form-message";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { loginAction } from "../actions";

export function LoginForm() {
  const [state, formAction] = useActionState(loginAction, null);
  return (
    <form action={formAction} className="flex flex-col gap-4">
      <Field label="사번" htmlFor="loginId">
        <Input id="loginId" name="loginId" autoComplete="username" autoCapitalize="characters" required autoFocus />
      </Field>
      <Field label="비밀번호" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <FormMessage state={state} />
      <SubmitButton size="lg" pendingText="확인 중…" className="w-full">
        로그인
      </SubmitButton>
    </form>
  );
}
