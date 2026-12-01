import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { logoutAction } from "@/modules/auth/actions";
import { ChangePasswordForm } from "@/modules/auth/components/change-password-form";

export const metadata: Metadata = { title: "비밀번호 변경" };

export default async function ChangePasswordPage() {
  const user = await requireUser({ allowPasswordChange: true });
  return (
    <>
      <h1 className="mb-1 text-lg font-semibold text-ink">비밀번호 변경</h1>
      <p className="mb-5 text-sm text-muted">
        {user.mustChangePassword
          ? `${user.name} 님, 처음 로그인하셨습니다. 사용할 비밀번호로 바꾼 뒤 시작합니다.`
          : `${user.name} 님의 비밀번호를 바꿉니다.`}
      </p>
      <ChangePasswordForm submitLabel="비밀번호 바꾸고 시작" />
      <form action={logoutAction} className="mt-4 border-t border-line pt-4">
        <button type="submit" className="text-sm text-muted underline-offset-2 hover:text-ink hover:underline">
          다른 계정으로 로그인
        </button>
      </form>
    </>
  );
}
