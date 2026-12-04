import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatAmount, formatQty } from "@/lib/decimal";
import { LEDGER_KIND_LABELS, SALES_INVOICE_KIND_LABELS } from "../labels";
import { ReasonActionButton } from "@/modules/master/components/reason-action-button";
import { correctReceiptPriceAction } from "../actions";
import type { FinanceSummary, PartnerBalances, PartnerLedger, PurchaseInvoiceRow, SalesInvoiceRow } from "../queries";

const won = (value: string | null) => (value === null ? "" : formatAmount(value));

/** 숫자 타일 한 줄(오늘·이번 달 매출, 미수금, 미지급금). 매출은 공급가, 잔액은 부가세 포함 합계다. */
export function FinanceTiles({ summary }: { summary: FinanceSummary }) {
  const tiles = [
    { id: "finance-sales-today", label: "오늘 매출(공급가)", value: summary.salesToday },
    { id: "finance-sales-month", label: "이번 달 매출(공급가)", value: summary.salesMonth },
    { id: "finance-receivable-total", label: "미수금(부가세 포함)", value: summary.receivable },
    { id: "finance-payable-total", label: "미지급금(부가세 포함)", value: summary.payable },
  ];
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.id} className="min-w-0 rounded-lg border border-line bg-surface px-4 py-3" data-testid={t.id}>
          <p className="text-xs text-muted">{t.label}</p>
          <p className="mt-1 truncate text-lg font-semibold tabular-nums text-ink">{formatAmount(t.value)}원</p>
        </div>
      ))}
    </div>
  );
}

/** 매출 목록. 출고를 확정하면 1건, 반품을 재입고·폐기로 검수하면 음수 1건이 자동으로 생긴다(직접 등록·수정하지 않는다). */
export function SalesInvoiceTable({ rows }: { rows: SalesInvoiceRow[] }) {
  if (rows.length === 0) return <EmptyState title="매출이 없습니다" description="출고를 확정하면 거래명세서 금액으로 매출이 자동으로 만들어집니다." />;
  return (
    <Table data-testid="sales-invoice-table">
      <THead>
        <tr>
          <TH>매출일</TH><TH>매출번호</TH><TH>구분</TH><TH>거래처</TH><TH>출고·반품번호</TH><TH>품목</TH>
          <TH numeric>공급가</TH><TH numeric>부가세</TH><TH numeric>합계</TH><TH numeric>매출원가</TH>
        </tr>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.id} data-testid="sales-invoice-row">
            <TD className="tabular-nums">{r.recognizedOn}</TD>
            <TD className="tabular-nums">{r.invoiceNo}</TD>
            <TD><Badge tone={r.kind === "return" ? "warning" : "neutral"}>{SALES_INVOICE_KIND_LABELS[r.kind]}</Badge></TD>
            <TD>{r.partnerName}</TD>
            <TD className="tabular-nums">{r.sourceNo ?? ""}</TD>
            <TD>{r.lines.map((l) => `${l.itemName} ${formatQty(l.qty)}${l.unit}`).join(", ")}</TD>
            <TD numeric>{won(r.supplyAmountKrw)}</TD>
            <TD numeric>{won(r.vatAmountKrw)}</TD>
            <TD numeric data-testid="sales-invoice-total">
              {won(r.totalAmountKrw)}
              {r.currency !== "KRW" && r.totalAmount !== null ? <span className="ml-1 text-xs text-faint">({formatAmount(r.totalAmount)} {r.currency})</span> : null}
            </TD>
            <TD numeric>
              {won(r.costAmount)}
              {r.hasUncosted ? <Badge tone="warning" className="ml-1.5">원가 미확정 포함</Badge> : null}
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

/** 매입 목록. 단가가 있는 구매 입고마다 1건이 자동으로 생긴다. */
/** canCorrect(finance.edit): 살아 있는 매입 줄에 "단가 정정" 버튼(2026-12-04). 되돌림 행은 "되돌림" 표시. */
export function PurchaseInvoiceTable({ rows, canCorrect = false }: { rows: PurchaseInvoiceRow[]; canCorrect?: boolean }) {
  if (rows.length === 0) return <EmptyState title="매입이 없습니다" description="단가가 있는 구매 입고가 등록되면 매입이 자동으로 만들어집니다. 단가 없이 들어온 입고는 '단가 미입력 입고'에서 단가를 넣습니다." />;
  return (
    <Table data-testid="purchase-invoice-table">
      <THead>
        <tr>
          <TH>매입일</TH><TH>입고번호</TH><TH>공급처</TH><TH>품목</TH><TH numeric>수량</TH><TH>구매발주</TH>
          <TH numeric>단가</TH><TH numeric>공급가</TH><TH numeric>부가세</TH><TH numeric>합계</TH>{canCorrect ? <TH /> : null}
        </tr>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.id} data-testid="purchase-invoice-row">
            <TD className="tabular-nums">{r.invoicedOn}</TD>
            <TD className="tabular-nums">
              {r.receiptNo}
              {r.kind === "reversal" ? (
                <span className="ml-1">
                  <Badge tone="neutral">되돌림</Badge>
                </span>
              ) : null}
            </TD>
            <TD>{r.partnerName}</TD>
            <TD>{r.itemName}</TD>
            <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
            <TD className="tabular-nums">{r.poNo ?? ""}</TD>
            <TD numeric>{won(r.unitPrice)}</TD>
            <TD numeric>{won(r.supplyAmount)}</TD>
            <TD numeric>{won(r.vatAmount)}</TD>
            <TD numeric data-testid="purchase-invoice-total">{won(r.totalAmount)}</TD>
            {canCorrect ? (
              <TD>
                {r.live ? (
                  <ReasonActionButton
                    action={correctReceiptPriceAction}
                    hidden={{ receiptId: r.receiptId }}
                    label="단가 정정"
                    title="입고 단가 정정"
                    description={`${r.receiptNo} · ${r.itemName} ${formatQty(r.qty)} ${r.unit}. 이 매입을 되돌리고 새 단가로 오늘 날짜의 매입을 만듭니다. 재고는 그대로이고, 이미 확정된 생산·매출 원가는 다시 계산하지 않습니다.`}
                    submitLabel="단가 정정"
                    pendingText="정정 중…"
                    amountField={{ name: "unitPrice", label: "새 단가(원)", defaultValue: r.unitPrice ?? "" }}
                    testId="purchase-correct-open"
                  />
                ) : null}
              </TD>
            ) : null}
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

/** 거래처 잔액표: 미수금 = 매출 합계 − 입금, 미지급금 = 매입 합계 − 지급(부가세 포함, 원화). 거래처를 누르면 원장이 아래에 열린다. */
export function BalanceTable({ balances, selectedId }: { balances: PartnerBalances; selectedId: number | null }) {
  if (balances.rows.length === 0) return <EmptyState title="거래 내역이 있는 거래처가 없습니다" description="매출·매입·입금·지급이 생기면 거래처별 잔액이 여기에 나옵니다." />;
  return (
    <Table data-testid="balance-table">
      <THead>
        <tr>
          <TH>거래처</TH><TH numeric>매출 합계</TH><TH numeric>입금</TH><TH numeric>미수금</TH><TH numeric>매입 합계</TH><TH numeric>지급</TH><TH numeric>미지급금</TH>
        </tr>
      </THead>
      <TBody>
        {balances.rows.map((r) => (
          <TR key={r.partnerId} className={r.partnerId === selectedId ? "bg-primary-soft" : undefined} data-testid={`balance-row-${r.code}`}>
            <TD>
              <Link href={`/finance?tab=balance&partner=${r.partnerId}`} className="font-medium text-ink hover:underline" scroll={false}>{r.name}</Link>
            </TD>
            <TD numeric>{formatAmount(r.salesTotal)}</TD>
            <TD numeric>{formatAmount(r.received)}</TD>
            <TD numeric className="font-semibold" data-testid="balance-receivable">{formatAmount(r.receivable)}</TD>
            <TD numeric>{formatAmount(r.purchaseTotal)}</TD>
            <TD numeric>{formatAmount(r.paid)}</TD>
            <TD numeric className="font-semibold" data-testid="balance-payable">{formatAmount(r.payable)}</TD>
          </TR>
        ))}
        <tr className="bg-subtle font-semibold">
          <TD>합계</TD><TD /><TD />
          <TD numeric data-testid="balance-receivable-total">{formatAmount(balances.receivable)}</TD>
          <TD /><TD />
          <TD numeric data-testid="balance-payable-total">{formatAmount(balances.payable)}</TD>
        </tr>
      </TBody>
    </Table>
  );
}

/** 거래처별 원장: 날짜순으로 매출·반품·입금·매입·지급과 그 줄까지의 미수금·미지급금 누계 */
export function PartnerLedgerTable({ ledger }: { ledger: PartnerLedger }) {
  return (
    <section className="mt-6 flex min-w-0 flex-col gap-2" data-testid="partner-ledger">
      <h2 className="text-base font-semibold text-ink">{ledger.name} 원장</h2>
      {ledger.entries.length === 0 ? (
        <EmptyState title="거래 내역이 없습니다" />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>날짜</TH><TH>구분</TH><TH>문서·수단</TH><TH>메모</TH><TH numeric>미수금 증감</TH><TH numeric>미수금 누계</TH><TH numeric>미지급금 증감</TH><TH numeric>미지급금 누계</TH>
            </tr>
          </THead>
          <TBody>
            {ledger.entries.map((e) => (
              <TR key={e.key} data-testid="ledger-row">
                <TD className="tabular-nums">{e.date}</TD>
                <TD>{LEDGER_KIND_LABELS[e.kind]}</TD>
                <TD className="tabular-nums">{e.ref ?? ""}</TD>
                <TD className="min-w-32 whitespace-normal">{e.note ?? ""}</TD>
                <TD numeric>{won(e.receivableDelta)}</TD>
                <TD numeric>{formatAmount(e.receivable)}</TD>
                <TD numeric>{won(e.payableDelta)}</TD>
                <TD numeric>{formatAmount(e.payable)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </section>
  );
}
