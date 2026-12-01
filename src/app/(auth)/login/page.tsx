import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CHANGE_PASSWORD_PATH, getCurrentUser } from "@/lib/auth";
import { homePathFor } from "@/lib/authz";
import { LoginForm } from "@/modules/auth/components/login-form";

export const metadata: Metadata = { title: "로그인" };

export default async function LoginPage() {
  // 유효한 세션이 있을 때만 내보낸다(쿠키만 남은 만료·비활성 세션은 여기서 다시 로그인).
  const user = await getCurrentUser();
  if (user) redirect(user.mustChangePassword ? CHANGE_PASSWORD_PATH : homePathFor(user.role));

  return (
    <>
      <h1 className="mb-1 text-lg font-semibold text-ink">로그인</h1>
      <p className="mb-5 text-sm text-muted">사번과 비밀번호를 입력해 주세요.</p>
      <LoginForm />
    </>
  );
}
