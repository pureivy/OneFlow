import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { AutoRefresh } from "@/hooks/use-auto-refresh";
import { requireOfficeUser } from "@/lib/auth";
import { can, FUNCTION_LABELS, ROLE_LABELS } from "@/lib/authz";
import { formatKoreanDate, today } from "@/lib/clock";

export const metadata: Metadata = { title: "현황판" };

export default async function DashboardPage() {
  const user = await requireOfficeUser();
  if (!can(user, "dashboard.view")) return <Forbidden />;
  const todayStr = await today();

  return (
    <>
      <AutoRefresh />
      <PageHeader title="현황판" description={formatKoreanDate(todayStr)} />
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader title="로그인 정보" />
          <CardBody>
            <dl className="grid grid-cols-[5rem_1fr] gap-y-2 text-sm">
              <dt className="text-muted">이름</dt>
              <dd className="font-medium text-ink" data-testid="dashboard-user-name">{user.name}</dd>
              <dt className="text-muted">사번</dt>
              <dd className="tabular-nums text-ink">{user.loginId}</dd>
              <dt className="text-muted">역할</dt>
              <dd className="flex flex-wrap items-center gap-1.5">
                <Badge tone="primary" data-testid="dashboard-user-role">{ROLE_LABELS[user.role]}</Badge>
                {user.isAdmin ? <Badge>시스템 관리자</Badge> : null}
              </dd>
              <dt className="text-muted">부서</dt>
              <dd className="text-ink">
                {user.departmentName
                  ? `${user.departmentName}${user.departmentFunction ? ` (${FUNCTION_LABELS[user.departmentFunction]})` : ""}`
                  : "소속 부서 없음"}
              </dd>
            </dl>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="오늘" />
          <CardBody>
            <p className="text-2xl font-semibold tracking-tight text-ink" data-testid="dashboard-today">
              {formatKoreanDate(todayStr)}
            </p>
            <p className="mt-1 text-sm text-muted">업무 날짜는 서울 시간 기준입니다.</p>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
