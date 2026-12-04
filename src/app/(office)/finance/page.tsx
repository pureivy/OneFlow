import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Forbidden } from "@/components/ui/forbidden";
import { ListFilter } from "@/components/ui/list-filter";
import { Pager } from "@/components/ui/pager";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, today } from "@/lib/clock";
import { formatAmount } from "@/lib/decimal";
import { PAGE_SIZE, parseDateParam, parsePageParam, resolvePage } from "@/lib/paging";
import { BalanceTable, FinanceTiles, PartnerLedgerTable, PurchaseInvoiceTable, SalesInvoiceTable } from "@/modules/finance/components/finance-tables";
import { PaymentBoard, UnpricedReceiptBoard } from "@/modules/finance/components/payment-board";
import { PurchaseOrderBoard } from "@/modules/finance/components/purchase-order-board";
import {
  PURCHASE_ORDER_FILTERS,
  getFinanceSummary,
  getPartnerBalances,
  getPartnerLedger,
  listPaymentPartners,
  listPayments,
  listPurchaseInvoices,
  listPurchaseOrders,
  listSalesInvoices,
  listUnpricedReceipts,
  summarizePayments,
  summarizePurchaseInvoices,
  summarizeSalesInvoices,
  type ListSummary,
} from "@/modules/finance/queries";
import { listSupplierOptions } from "@/modules/inventory/ops-queries";
import { listItemOptions } from "@/modules/inventory/queries";
import { listCustomerOptions } from "@/modules/orders/queries";
import { idParam, pickParam } from "@/modules/master/filters";
import { DownloadLink } from "@/modules/reports/components/download-link";
import { EXPORT_LABELS, canExport, type ExportDataset } from "@/modules/reports/export";
import { parseRange } from "@/modules/reports/period";

export const metadata: Metadata = { title: "구매·재무" };

const TAB_KEYS = ["sales", "purchases", "po", "payments", "balance", "unpriced"] as const;
type TabKey = (typeof TAB_KEYS)[number];

/** 조회 합계 한 줄(금액 권한이 없으면 건수만 — 조회 함수가 금액을 주지 않는다). */
function SummaryLine({ summary }: { summary: ListSummary }) {
  return (
    <p className="mb-3 text-sm text-muted" data-testid="list-summary">
      조회 {summary.count.toLocaleString("ko-KR")}건
      {summary.total !== null ? ` · 공급가 ${formatAmount(summary.supply!)} · 부가세 ${formatAmount(summary.vat!)} · 합계 ${formatAmount(summary.total)}` : ""}
    </p>
  );
}

/**
 * 구매·재무. 구매발주는 사무 전원이 보고(purchase.view. 단가·금액은 금액 권한자만), 매출·매입·입금·지급·거래처 잔액은
 * finance.view(대표·관리·영업 = 금액 권한자)만 본다. 단가 미입력 입고는 단가를 넣을 수 있는 사람(finance.edit)에게만 나온다.
 * 매출·매입은 출고 확정·구매 입고에서 자동으로 생기고 여기서 직접 만들거나 고치지 않는다.
 */
export default async function FinancePage({ searchParams }: PageProps<"/finance">) {
  const user = await requireOfficeUser();
  if (!can(user, "purchase.view")) return <Forbidden />;

  const params = await searchParams;
  const showAmount = can(user, "view_amount");
  const canFinance = can(user, "finance.view") && showAmount;
  const canFinanceEdit = can(user, "finance.edit") && showAmount;
  const amount = { includeAmount: showAmount };
  const todayStr = await today();
  // 매출·매입·입금·지급 목록의 조건과 쪽(2026-12-04). 조건을 바꾸면 GET 폼이 page 를 싣지 않아 1쪽으로 간다.
  const from = parseDateParam(params.from);
  const to = parseDateParam(params.to);
  const partnerId = idParam(params.partner);
  const requestedPage = parsePageParam(params.page);
  const listFilter = { from, to, partnerId };
  const pageParams = (tabKey: string) => ({ tab: tabKey, from, to, partner: partnerId === null ? null : String(partnerId) });

  const unpriced = canFinanceEdit ? await listUnpricedReceipts() : [];
  const tabs: TabItem[] = [
    ...(canFinance ? [{ key: "sales", label: "매출" }, { key: "purchases", label: "매입" }] : []),
    { key: "po", label: "구매발주" },
    ...(canFinance ? [{ key: "payments", label: "입금·지급" }, { key: "balance", label: "거래처 잔액" }] : []),
    ...(canFinanceEdit ? [{ key: "unpriced", label: unpriced.length > 0 ? `단가 미입력 입고 ${unpriced.length}` : "단가 미입력 입고" }] : []),
  ];
  const fallback: TabKey = canFinance ? "sales" : "po";
  const picked = pickTab(params.tab, TAB_KEYS, fallback);
  // 권한 없는 탭 주소로 들어오면 볼 수 있는 첫 탭을 보여 준다(조회 함수도 금액을 주지 않는다).
  const tab: TabKey = tabs.some((t) => t.key === picked) ? picked : fallback;

  // 내려받기(M11): 탭마다 같은 자료의 CSV. 기간을 주지 않으면 이번 달 1일 ~ 오늘이다(다른 기간은 보고 화면에서 고른다).
  const exportDataset: ExportDataset | null = tab === "sales" ? "sales" : tab === "purchases" ? "purchases" : tab === "payments" ? "payments" : tab === "balance" ? "partner-balances" : null;

  // 고른 기간으로 내려받는다(거래처 조건은 CSV 에 넣지 않는다). 기간을 비우면 이번 달 1일 ~ 오늘(내보내기의 기본값).
  const hasPeriod = from !== null || to !== null;
  const exportParams = hasPeriod && exportDataset !== "partner-balances" ? { from, to } : undefined;
  const exportLabel = (dataset: ExportDataset) => {
    if (dataset === "partner-balances") return undefined;
    if (!hasPeriod) return `이번 달 ${EXPORT_LABELS[dataset]} 내려받기(CSV)`;
    const range = parseRange(from, to, todayStr);
    return `${range.from}~${range.to} ${EXPORT_LABELS[dataset]} 내려받기(CSV)`;
  };

  let content: React.ReactNode;
  if (tab === "sales") {
    const [summary, listSummary, customers] = await Promise.all([getFinanceSummary(todayStr, amount), summarizeSalesInvoices(listFilter, amount), listCustomerOptions()]);
    const { page, offset } = resolvePage(requestedPage, listSummary.count);
    const rows = await listSalesInvoices({ ...listFilter, limit: PAGE_SIZE, offset }, amount);
    content = (
      <>
        {summary ? <FinanceTiles summary={summary} /> : null}
        <ListFilter basePath="/finance" hidden={{ tab: "sales" }} period={{ from, to }} partner={{ value: partnerId, options: customers, label: "매출처" }} />
        <SummaryLine summary={listSummary} />
        <SalesInvoiceTable rows={rows} />
        <Pager total={listSummary.count} page={page} basePath="/finance" params={pageParams("sales")} />
      </>
    );
  } else if (tab === "purchases") {
    const [listSummary, suppliers] = await Promise.all([summarizePurchaseInvoices(listFilter, amount), listSupplierOptions()]);
    const { page, offset } = resolvePage(requestedPage, listSummary.count);
    const rows = await listPurchaseInvoices({ ...listFilter, limit: PAGE_SIZE, offset }, amount);
    content = (
      <>
        <ListFilter basePath="/finance" hidden={{ tab: "purchases" }} period={{ from, to }} partner={{ value: partnerId, options: suppliers, label: "매입처" }} />
        <SummaryLine summary={listSummary} />
        <PurchaseInvoiceTable rows={rows} canCorrect={canFinanceEdit} />
        <Pager total={listSummary.count} page={page} basePath="/finance" params={pageParams("purchases")} />
      </>
    );
  } else if (tab === "po") {
    const canEdit = can(user, "purchase.edit");
    const status = pickParam(params.status, PURCHASE_ORDER_FILTERS, "open");
    const [orders, suppliers, items] = await Promise.all([
      listPurchaseOrders({ status }, todayStr, amount),
      canEdit ? listSupplierOptions() : Promise.resolve([]),
      canEdit ? listItemOptions() : Promise.resolve([]),
    ]);
    // 사 오는 품목만 고르게 한다(완제품은 뺀다. 반제품은 외주로 받아 올 수 있어 남긴다).
    const buyable = items.filter((i) => i.itemType !== "finished").map((i) => ({ id: i.id, code: i.code, name: i.name, unit: i.unit }));
    content = (
      <>
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="상태">
          <Link href="/finance?tab=po" className={buttonClass(status === "open" ? "secondary" : "ghost", "sm")} aria-current={status === "open" ? "true" : undefined}>진행 중</Link>
          <Link href="/finance?tab=po&status=all" className={buttonClass(status === "all" ? "secondary" : "ghost", "sm")} aria-current={status === "all" ? "true" : undefined}>전체</Link>
        </div>
        <PurchaseOrderBoard orders={orders} suppliers={suppliers.map((s) => ({ id: s.id, code: s.code, name: s.name }))} items={buyable} canEdit={canEdit} showAmount={showAmount} today={todayStr} />
      </>
    );
  } else if (tab === "payments") {
    const [listSummary, partners] = await Promise.all([summarizePayments(listFilter, amount), listPaymentPartners()]);
    const { page, offset } = resolvePage(requestedPage, listSummary.count);
    const rows = await listPayments({ ...listFilter, limit: PAGE_SIZE, offset }, amount);
    content = (
      <>
        <ListFilter basePath="/finance" hidden={{ tab: "payments" }} period={{ from, to }} partner={{ value: partnerId, options: partners }} />
        <p className="mb-3 text-sm text-muted" data-testid="list-summary">
          조회 {listSummary.count.toLocaleString("ko-KR")}건
          {listSummary.receivedTotal !== null ? ` · 입금 ${formatAmount(listSummary.receivedTotal)} · 지급 ${formatAmount(listSummary.paidTotal!)}` : ""}
        </p>
        <PaymentBoard rows={rows} partners={canFinanceEdit ? partners : []} canEdit={canFinanceEdit} today={todayStr} />
        <Pager total={listSummary.count} page={page} basePath="/finance" params={pageParams("payments")} />
      </>
    );
  } else if (tab === "balance") {
    const partnerId = idParam(params.partner);
    const [balances, ledger] = await Promise.all([getPartnerBalances(todayStr, amount), partnerId === null ? Promise.resolve(null) : getPartnerLedger(partnerId, todayStr, amount)]);
    content = balances ? (
      <>
        <BalanceTable balances={balances} selectedId={ledger?.partnerId ?? null} />
        {ledger ? <PartnerLedgerTable ledger={ledger} /> : balances.rows.length > 0 ? <p className="mt-2 text-sm text-muted">거래처 이름을 누르면 그 거래처의 원장(날짜순 내역과 누계)이 아래에 나옵니다.</p> : null}
      </>
    ) : (
      <Forbidden />
    );
  } else {
    content = <UnpricedReceiptBoard rows={unpriced} />;
  }

  return (
    <>
      <PageHeader
        title="구매·재무"
        description={`${formatKoreanDate(todayStr)} 기준 · 손익(매출·원가)은 공급가, 거래처 잔액과 입금·지급은 부가세 포함 합계입니다.`}
        actions={exportDataset && canExport(user, exportDataset) ? <DownloadLink dataset={exportDataset} params={exportParams} label={exportLabel(exportDataset)} /> : undefined}
      />
      <LinkTabs tabs={tabs} current={tab} basePath="/finance" />
      {content}
    </>
  );
}
