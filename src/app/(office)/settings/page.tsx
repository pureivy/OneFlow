import type { Metadata } from "next";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { ChangePasswordForm } from "@/modules/auth/components/change-password-form";

export const metadata: Metadata = { title: "설정" };

export default async function SettingsPage() {
  const user = await requireOfficeUser();
  if (!can(user, "settings.password")) return <Forbidden />;
  return (
    <>
      <PageHeader title="설정" description={`${user.name} (${user.loginId})`} />
      <Card className="max-w-md">
        <CardHeader title="내 비밀번호 변경" description="바꾸면 다른 기기에서는 로그아웃됩니다." />
        <CardBody>
          <ChangePasswordForm />
        </CardBody>
      </Card>
    </>
  );
}
