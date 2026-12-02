import { formatQty, formatWon } from "@/lib/decimal";
import { REPORT_KIND_LABELS } from "./labels";
import { formatReportPeriod } from "./period";
import type { ReportSnapshot } from "./snapshot";

/**
 * 템플릿 보고(M12): AI 호출이 실패했을 때 스냅샷 숫자로 만드는 정해진 문장. 모델을 쓰지 않는다.
 * AI 가 쓴 글처럼 보이지 않게 첫 줄에 "[기본 양식]"을 적고, 판단·해석 없이 숫자만 문장으로 옮긴다.
 * 순수 함수라 같은 스냅샷이면 항상 같은 글이다.
 */
export const TEMPLATE_PREFIX = "[기본 양식]";

const won = (value: string) => `${formatWon(value)}원`;
const pct = (value: string | null) => (value === null ? "이익률 없음(매출 0)" : `이익률 ${value}%`);

export function templateNarrative(snapshot: ReportSnapshot): string {
  const { period, monthPnl, status } = snapshot;
  const lines: string[] = [];
  lines.push(`${TEMPLATE_PREFIX} ${REPORT_KIND_LABELS[snapshot.kind]} · ${formatReportPeriod(snapshot)} (기준일 ${snapshot.asOf})`);
  lines.push("");
  lines.push(`기간 매출(공급가)은 ${won(period.profit.sales)}, 매출원가는 ${won(period.profit.cost)}, 매출총이익은 ${won(period.profit.profit)}(${pct(period.profit.marginPct)})입니다.`);
  lines.push(`같은 기간 발주 금액은 ${won(period.orderAmount)}, 입금은 ${won(period.cash.inAmount)}, 지급은 ${won(period.cash.outAmount)}입니다.`);
  if (period.production.count > 0) lines.push(`완료한 생산지시는 ${period.production.count}건이고 생산원가 합계는 ${won(period.production.totalCost)}입니다.`);
  else lines.push("기간 안에 완료한 생산지시는 없습니다.");
  if (period.items.length > 0) {
    const top = period.items[0];
    lines.push(`매출이 가장 큰 제품은 ${top.itemName}(${formatQty(top.qty)} ${top.unit}, ${won(top.sales)})입니다.`);
  }
  lines.push("");
  lines.push(
    `${monthPnl.month.slice(0, 7)} 손익(1일 ~ ${snapshot.asOf}): 매출 ${won(monthPnl.sales)}, 매출원가 ${won(monthPnl.cost)}, 매출총이익 ${won(monthPnl.grossProfit)}(${pct(monthPnl.grossPct)}), 기타비용 ${won(monthPnl.otherCost)}, 영업이익 ${won(monthPnl.operatingProfit)}.`,
  );
  lines.push("");
  lines.push(`${status.asOf} 현재 미수금은 ${won(status.finance.receivable)}, 미지급금은 ${won(status.finance.payable)}입니다(부가세 포함).`);
  lines.push(
    `납기가 지난 미출고 발주 ${status.orders.delayed.orders}건, 미출고 발주 ${status.orders.unshipped.orders}건, 출고 누락 ${status.shipping.overdueOpen}건, 안전재고보다 적은 품목 ${status.stock.belowSafetyCount}개, 폐기할 LOT ${status.stock.scrapDueCount}개, 기한이 지난 업무 ${status.tasks.overdue}건입니다.`,
  );
  lines.push(`확인하지 않은 품질 부적합 ${status.openNonconformances}건, 담당자 없는 직무 ${status.vacantPositions}개, 만료됐거나 곧 만료되는 인증 ${status.certificationsExpiring}건, 단가 미입력 입고 ${status.unpricedReceipts}건입니다.`);
  if (period.profit.hasUncosted || monthPnl.hasUncosted) lines.push("원가가 확정되지 않은 자재·LOT 이 섞여 있어 매출원가가 실제보다 낮을 수 있습니다.");
  return lines.join("\n");
}
