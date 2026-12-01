import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { loadVacantPositions } from "../loaders";
import type { DashboardPanel } from "../types";

const VIA_LABELS = { head: "부서장", ceo: "대표" } as const;

/** 담당자 없는 직무. 공석인 동안 그 직무의 업무가 누구에게 넘어가 있는지 함께 보여 준다. 대표·부서장에게만 보인다. */
export const vacantPositionsPanel: DashboardPanel = {
  key: "vacant-positions",
  zone: "main",
  visible: (ctx) => ctx.scope.kind === "all" || ctx.scope.kind === "department",
  Component: async ({ ctx }) => {
    const vacant = await loadVacantPositions(ctx);
    return (
      <Card data-testid="panel-vacant" data-count={vacant.length}>
        <CardHeader title="담당자 없는 직무" />
        <CardBody>
          {vacant.length === 0 ? (
            <p className="text-sm text-muted">모든 직무에 담당자가 있습니다.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {vacant.map((p) => (
                <li key={p.positionId} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                  <span className="min-w-0 text-sm">
                    <Link href={`/duties/${p.positionId}`} className="font-medium break-words text-primary underline underline-offset-2">{p.positionName}</Link>
                    <span className="ml-2 text-muted">{p.departmentName}</span>
                  </span>
                  {p.via && p.coveredBy ? <Badge tone="warning">{VIA_LABELS[p.via]} {p.coveredBy} 대행</Badge> : <Badge tone="danger">대행자 없음</Badge>}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    );
  },
};
