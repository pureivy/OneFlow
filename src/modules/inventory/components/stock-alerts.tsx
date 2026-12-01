import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatQty } from "@/lib/decimal";
import { LOT_STATE_LABELS, LOT_STATE_TONES } from "../labels";
import type { ExpiryAlertRow, LongTermRow, SafetyShortageRow, ScrapDueRow } from "../queries";

function Section({ title, description, count, empty, children, testId }: { title: string; description: string; count: number; empty: string; children: React.ReactNode; testId: string }) {
  return (
    <section className="flex flex-col gap-2" data-testid={testId}>
      <div>
        <h2 className="text-base font-semibold text-ink">
          {title} <span className="ml-1 text-sm font-normal tabular-nums text-muted">{count}건</span>
        </h2>
        <p className="text-sm text-muted">{description}</p>
      </div>
      {count === 0 ? <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-6 text-center text-sm text-muted">{empty}</p> : children}
    </section>
  );
}

/** "주의 재고": 안전재고 부족 · 폐기 예정 · 소비기한 임박/만료 · 장기재고. 조회할 때 오늘 날짜로 계산한다(저장된 상태가 아니다). */
export function StockAlerts({
  belowSafety,
  expiry,
  scrapDue,
  longTerm,
  settings,
}: {
  belowSafety: SafetyShortageRow[];
  scrapDue: ScrapDueRow[];
  expiry: ExpiryAlertRow[];
  longTerm: LongTermRow[];
  settings: { expiryWarningDays: number; longTermDays: number };
}) {
  return (
    <div className="flex flex-col gap-8">
      <Section title="안전재고 부족" description="가용재고가 품목의 안전재고보다 적은 품목입니다." count={belowSafety.length} empty="안전재고보다 적은 품목이 없습니다." testId="alert-safety">
        <Table>
          <THead>
            <tr><TH>코드</TH><TH>품목</TH><TH numeric>가용재고</TH><TH numeric>안전재고</TH><TH numeric>부족</TH></tr>
          </THead>
          <TBody>
            {belowSafety.map((r) => (
              <TR key={r.itemId}>
                <TD className="tabular-nums">{r.code}</TD>
                <TD>{r.name}</TD>
                <TD numeric>{formatQty(r.available)} {r.unit}</TD>
                <TD numeric>{formatQty(r.safetyStock)}</TD>
                <TD numeric className="font-medium text-danger">{formatQty(r.shortage)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Section>

      <Section
        title="폐기 예정"
        description="소비기한이 지났거나 부적합으로 판정됐는데 재고가 남아 있는 LOT 입니다. 가용재고에서는 이미 빠져 있습니다. 폐기로 기록하면 목록에서 사라집니다."
        count={scrapDue.length}
        empty="폐기할 LOT 이 없습니다."
        testId="alert-scrap-due"
      >
        <Table>
          <THead>
            <tr><TH>품목</TH><TH>LOT 번호</TH><TH>사유</TH><TH>소비기한</TH><TH numeric>수량</TH></tr>
          </THead>
          <TBody>
            {scrapDue.map((r) => (
              <TR key={r.lotId}>
                <TD>{r.itemName}</TD>
                <TD className="tabular-nums">{r.lotNo}</TD>
                <TD>
                  <Badge tone="danger">{r.cause === "rejected" ? "부적합" : `기한 ${r.daysOverdue ?? 0}일 지남`}</Badge>
                </TD>
                <TD className="tabular-nums">{r.expiresOn ?? "없음"}</TD>
                <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Section>

      <Section
        title="소비기한 임박·만료"
        description={`소비기한이 지났거나 ${settings.expiryWarningDays}일 안에 끝나는 LOT 입니다. 기한이 지난 LOT 은 가용재고에서 빠집니다.`}
        count={expiry.length}
        empty="소비기한이 임박하거나 지난 LOT 이 없습니다."
        testId="alert-expiry"
      >
        <Table>
          <THead>
            <tr><TH>품목</TH><TH>LOT 번호</TH><TH>소비기한</TH><TH>남은 기간</TH><TH>상태</TH><TH numeric>수량</TH></tr>
          </THead>
          <TBody>
            {expiry.map((r) => (
              <TR key={r.lotId}>
                <TD>{r.itemName}</TD>
                <TD className="tabular-nums">{r.lotNo}</TD>
                <TD className="tabular-nums">{r.expiresOn}</TD>
                <TD>{r.expired ? <Badge tone="danger">{-r.daysToExpiry}일 지남</Badge> : <Badge tone="warning">{r.daysToExpiry === 0 ? "오늘까지" : `${r.daysToExpiry}일 남음`}</Badge>}</TD>
                <TD><Badge tone={LOT_STATE_TONES[r.state]}>{LOT_STATE_LABELS[r.state]}</Badge></TD>
                <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Section>

      <Section
        title="장기재고"
        description={`처음 입고된 지 ${settings.longTermDays}일이 넘었고 최근 ${settings.longTermDays}일 동안 생산 투입·출고가 없는 LOT 입니다.`}
        count={longTerm.length}
        empty="오래 묵은 LOT 이 없습니다."
        testId="alert-long-term"
      >
        <Table>
          <THead>
            <tr><TH>품목</TH><TH>LOT 번호</TH><TH>처음 입고</TH><TH numeric>지난 일수</TH><TH>마지막 출고</TH><TH numeric>수량</TH></tr>
          </THead>
          <TBody>
            {longTerm.map((r) => (
              <TR key={r.lotId}>
                <TD>{r.itemName}</TD>
                <TD className="tabular-nums">{r.lotNo}</TD>
                <TD className="tabular-nums">{r.firstInOn}</TD>
                <TD numeric>{r.daysSinceFirstIn}일</TD>
                <TD className="tabular-nums">{r.lastOutOn ?? "없음"}</TD>
                <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Section>
    </div>
  );
}
