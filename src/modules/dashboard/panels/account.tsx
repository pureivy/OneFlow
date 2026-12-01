import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FUNCTION_LABELS, ROLE_LABELS } from "@/lib/authz";
import { formatKoreanDate } from "@/lib/clock";
import type { DashboardPanel } from "../types";

/** 로그인 정보와 오늘 날짜(M0 현황판에 있던 것. 맨 아래에 둔다). */
export const accountPanel: DashboardPanel = {
  key: "account",
  zone: "main",
  Component: ({ ctx: { user, asOf } }) => (
    <Card data-testid="panel-account">
      <CardHeader title="로그인 정보" />
      <CardBody>
        <dl className="grid grid-cols-[5rem_1fr] gap-y-2 text-sm">
          <dt className="text-muted">이름</dt>
          <dd className="font-medium text-ink" data-testid="dashboard-user-name">{user.name}</dd>
          <dt className="text-muted">사번</dt>
          <dd className="text-ink tabular-nums">{user.loginId}</dd>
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
          <dt className="text-muted">오늘</dt>
          <dd className="text-ink" data-testid="dashboard-today">{formatKoreanDate(asOf)}</dd>
        </dl>
        <p className="mt-2 text-xs text-muted">업무 날짜는 서울 시간 기준입니다.</p>
      </CardBody>
    </Card>
  ),
};
