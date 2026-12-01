import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatKoreanDate } from "@/lib/clock";
import { listHighlightReports } from "../queries";
import type { DashboardPanel } from "../types";

const DAYS = 7;

/** 주요 업무보고·특이사항: 직원이 업무일지에서 "주요 업무보고로 올리기"를 켠 것(최근 7일). */
export const highlightsPanel: DashboardPanel = {
  key: "highlights",
  zone: "main",
  Component: async ({ ctx }) => {
    const reports = await listHighlightReports(ctx.asOf, ctx.scope, DAYS);
    return (
      <Card data-testid="panel-highlights">
        <CardHeader title="주요 업무보고·특이사항" description={`최근 ${DAYS}일`} />
        <CardBody>
          {reports.length === 0 ? (
            <p className="text-sm text-muted">올라온 보고가 없습니다.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {reports.map((r) => (
                <li key={r.id} className="py-2.5 first:pt-0 last:pb-0" data-testid="highlight-item">
                  <p className="text-xs text-muted">
                    {formatKoreanDate(r.workDate)} · {r.employeeName}
                    {r.departmentName ? ` · ${r.departmentName}` : ""}
                  </p>
                  {r.issuesText ? <p className="mt-1 text-sm break-words whitespace-pre-wrap text-ink">{r.issuesText}</p> : null}
                  {r.content ? <p className="mt-1 text-sm break-words whitespace-pre-wrap text-muted">{r.content}</p> : null}
                  {!r.issuesText && !r.content ? <p className="mt-1 text-sm text-muted">내용 없이 올린 보고입니다.</p> : null}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    );
  },
};
