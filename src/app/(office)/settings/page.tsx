import type { Metadata } from "next";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { ChangePasswordForm } from "@/modules/auth/components/change-password-form";
import { InventorySettingsForm } from "@/modules/inventory/components/inventory-settings-form";
import { getInventorySettings } from "@/modules/inventory/queries";
import { systemNow } from "@/lib/clock";
import { dec } from "@/lib/decimal";
import { TerminalManager } from "@/modules/org/components/terminal-manager";
import { listTerminals } from "@/modules/org/terminal-service";
import { LaborRateForm, QcCheckManager } from "@/modules/production/components/production-settings";
import { getLaborRate } from "@/modules/production/queries";
import { listQcChecks, listQcItemOptions } from "@/modules/production/result-queries";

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
      {can(user, "inventory.adjust") ? (
        <Card className="mt-6 max-w-md" data-testid="inventory-settings">
          <CardHeader title="재고 기준 일수" description="소비기한 임박·장기재고를 가르는 기준입니다. 저장하면 재고 화면과 현황판에 바로 반영됩니다." />
          <CardBody>
            <InventorySettingsForm {...(await getInventorySettings())} />
          </CardBody>
        </Card>
      ) : null}
      {can(user, "view_amount") ? (
        <Card className="mt-6 max-w-md" data-testid="labor-rate-settings">
          <CardHeader title="표준 가공비 단가" description="생산지시를 완료할 때 작업시간에 곱해 가공비를 계산합니다. 단위원가 = (투입 자재비 + 가공비) ÷ 양품 수량." />
          <CardBody>
            <LaborRateForm rate={dec(await getLaborRate()).toString()} />
          </CardBody>
        </Card>
      ) : null}
      {can(user, "qc.verify") ? (
        <Card className="mt-6 max-w-2xl" data-testid="qc-check-settings">
          <CardHeader title="품질 점검 항목" description="현장 패드의 품질 점검에 나오는 항목입니다. 필수 항목은 기록해야 생산지시를 완료할 수 있습니다." />
          <CardBody>
            <QcCheckManager checks={await listQcChecks()} items={await listQcItemOptions()} />
          </CardBody>
        </Card>
      ) : null}
      {can(user, "user.manage") ? (
        <Card className="mt-6 max-w-2xl" data-testid="terminal-settings">
          <CardHeader title="현장 단말 계정" description="태블릿을 새로 들이면 단말 계정을 만들고, 잃어버렸으면 사용 중지하거나 로그인을 끊고 비밀번호를 재설정합니다." />
          <CardBody>
            <TerminalManager terminals={(await listTerminals(systemNow())).map((t) => ({ id: t.id, loginId: t.loginId, displayName: t.displayName, isActive: t.isActive, mustChangePassword: t.mustChangePassword, sessions: t.sessions }))} />
          </CardBody>
        </Card>
      ) : null}
    </>
  );
}
