import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { attendanceScopeFor } from "@/modules/hr/access";
import { loadAttendanceAttention } from "@/modules/hr/dashboard";
import type { DashboardPanel } from "../types";

function Tile({ label, value, tone, testId }: { label: string; value: number; tone?: "danger" | "warning"; testId: string }) {
  const color = value > 0 && tone === "danger" ? "text-danger" : value > 0 && tone === "warning" ? "text-warning" : "text-ink";
  return (
    <div className="min-w-0 rounded-md border border-line px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className={`text-xl font-semibold tabular-nums ${color}`} data-testid={testId}>
        {value}
      </p>
    </div>
  );
}

/**
 * 오늘 근태(M13): 출근·미출근·휴가·퇴근 누락. 범위는 관리 담당·대표 = 전 직원, 부서장 = 자기 부서, 그 밖 = 본인.
 * 범위 안에 근태 대상(근무 형태가 있는 직원)이 없으면 패널을 그리지 않는다. 휴가는 유형·사유 없이 "휴가"로만 센다.
 */
export const attendancePanel: DashboardPanel = {
  key: "attendance",
  zone: "main",
  visible: (ctx) => can(ctx.user, "hr.self"),
  Component: async ({ ctx }) => {
    const data = await loadAttendanceAttention(ctx);
    if (!data.hasTargets) return null;
    const scope = attendanceScopeFor(ctx.user);
    const href = scope.kind === "all" || scope.kind === "department" ? "/hr?tab=team" : "/hr";
    return (
      <Card data-testid="panel-attendance">
        <CardHeader
          title="오늘 근태"
          description={scope.kind === "all" ? "전 직원" : scope.kind === "department" ? "우리 부서" : "내 근태"}
          action={<Link href={href} className="text-sm whitespace-nowrap text-primary underline underline-offset-2">근태·휴가</Link>}
        />
        <CardBody className="p-4">
          {data.today ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Tile label="출근" value={data.today.present} testId="attendance-present" />
              <Tile label="미출근" value={data.today.notIn} tone="warning" testId="attendance-not-in" />
              <Tile label="휴가" value={data.today.onLeave} testId="attendance-on-leave" />
              <Tile label="퇴근 누락" value={data.today.missingOut} tone="danger" testId="attendance-missing-out" />
            </div>
          ) : (
            <p className="text-sm text-muted" data-testid="attendance-setup-needed">
              설정 필요: {data.missingSettings.join(", ")}. 근태 설정을 넣기 전에는 판정하지 않습니다.
            </p>
          )}
        </CardBody>
      </Card>
    );
  },
};
