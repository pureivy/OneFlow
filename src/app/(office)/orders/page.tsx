import { Pager } from "@/components/ui/pager";
import { PAGE_SIZE, parsePageParam, resolvePage } from "@/lib/paging";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { Forbidden } from "@/components/ui/forbidden";
import { Input, Select } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { DownloadLink } from "@/modules/reports/components/download-link";
import { canExport } from "@/modules/reports/export";

import { PARTNER_REGIONS } from "@/db/schema";
import { AutoRefresh } from "@/hooks/use-auto-refresh";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, isDateString, today } from "@/lib/clock";
import { listItemOptions } from "@/modules/inventory/queries";
import { firstParam, idParam, pickParam } from "@/modules/master/filters";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { LeadBoard } from "@/modules/orders/components/lead-board";
import { OrderBoard } from "@/modules/orders/components/order-board";
import { RequirementTable } from "@/modules/orders/components/requirement-table";
import { BOARD_STATUS_FILTERS, BOARD_STATUS_FILTER_LABELS, LEAD_STAGE_LABELS } from "@/modules/orders/labels";
import {
  LEAD_STAGE_FILTERS,
  getOrderDemand,
  listCustomerOptions,
  listLeads,
  listOrderBoardPage,
  listPartnerItemPrices,
  listPositionOptions,
} from "@/modules/orders/queries";

export const metadata: Metadata = { title: "발주" };

const TAB_KEYS = ["board", "leads"] as const;
type TabKey = (typeof TAB_KEYS)[number];
const REGION_FILTERS = ["all", ...PARTNER_REGIONS] as const;

function dateParam(value: string | string[] | undefined): string | null {
  const v = firstParam(value);
  return isDateString(v) ? v : null;
}

/**
 * 발주 통합관리. "발주 현황"은 전 부서가 같이 보는 표 하나이고(탭이 보이는 동안 15초마다 새로 읽는다),
 * "영업 진행"은 영업·관리만 본다. 조건(상태·국내/해외·거래처·납기 기간)은 URL 에 둔다.
 */
export default async function OrdersPage({ searchParams }: PageProps<"/orders">) {
  const user = await requireOfficeUser();
  if (!can(user, "order.view")) return <Forbidden />;

  const params = await searchParams;
  const canLeads = can(user, "lead.view");
  const showAmount = can(user, "view_amount");
  const tabs: TabItem[] = [{ key: "board", label: "발주 현황" }, ...(canLeads ? [{ key: "leads", label: "영업 진행" }] : [])];
  const picked = pickTab(params.tab, TAB_KEYS, "board");
  const tab: TabKey = picked === "leads" && !canLeads ? "board" : picked;
  const todayStr = await today();

  let content: React.ReactNode;
  if (tab === "board") {
    // 등록·변경은 단가를 다루므로 금액 권한도 함께 있어야 폼을 연다(order.edit 인 영업·대표는 모두 금액 권한자다).
    const canEdit = can(user, "order.edit") && showAmount;
    const status = pickParam(params.status, BOARD_STATUS_FILTERS, "active");
    const region = pickParam(params.region, REGION_FILTERS, "all");
    const partnerId = idParam(params.partner);
    const dueFrom = dateParam(params.from);
    const dueTo = dateParam(params.to);
    const openOrderId = idParam(params.order);
    const filtered = status !== "active" || region !== "all" || partnerId !== null || dueFrom !== null || dueTo !== null;

    const demand = await getOrderDemand(todayStr);
    // 쪽 나누기(2026-12-04): 범위를 넘는 쪽이면 마지막 쪽을 다시 읽는다(전체 건수는 판정 뒤에야 안다).
    const boardFilter = { status, region, partnerId, dueFrom, dueTo, includeOrderId: openOrderId };
    const requestedPage = parsePageParam(params.page);
    const loadPage = (p: number) => listOrderBoardPage(boardFilter, todayStr, { includeAmount: showAmount, demand }, { offset: (p - 1) * PAGE_SIZE, limit: PAGE_SIZE });
    const [firstTry, customers, items, prices] = await Promise.all([
      loadPage(requestedPage),
      listCustomerOptions(),
      canEdit ? listItemOptions() : Promise.resolve([]),
      canEdit ? listPartnerItemPrices() : Promise.resolve([]),
    ]);
    const boardPage = resolvePage(requestedPage, firstTry.total);
    const { orders, total: boardTotal } = boardPage.page === requestedPage ? firstTry : await loadPage(boardPage.page);
    // 파는 품목(완제품·반제품)만 고르게 한다.
    const sellable = items.filter((i) => i.itemType === "finished" || i.itemType === "semi").map((i) => ({ id: i.id, code: i.code, name: i.name, unit: i.unit }));

    content = (
      <>
        <AutoRefresh />
        <RequirementTable rows={demand.requirements} canPlan={can(user, "production.plan")} />
        <Form key={`${status}|${region}|${partnerId}|${dueFrom}|${dueTo}`} action="/orders" className="mb-4 flex flex-wrap items-end gap-2" role="search">
          <Select name="status" defaultValue={status} aria-label="상태" className="w-auto">
            {BOARD_STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>{BOARD_STATUS_FILTER_LABELS[s]}</option>
            ))}
          </Select>
          <Select name="region" defaultValue={region} aria-label="국내·해외" className="w-auto">
            <option value="all">국내·해외 전체</option>
            {PARTNER_REGIONS.map((r) => (
              <option key={r} value={r}>{PARTNER_REGION_LABELS[r]}</option>
            ))}
          </Select>
          <Select name="partner" defaultValue={partnerId === null ? "" : String(partnerId)} aria-label="거래처" className="w-auto max-w-56">
            <option value="">거래처 전체</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
          <Input type="date" name="from" defaultValue={dueFrom ?? ""} aria-label="납기 시작일" className="w-auto" />
          <Input type="date" name="to" defaultValue={dueTo ?? ""} aria-label="납기 종료일" className="w-auto" />
          <Button type="submit" variant="secondary">조회</Button>
          {filtered ? <Link href="/orders" className={buttonClass("ghost")}>초기화</Link> : null}
        </Form>
        <OrderBoard
          key={openOrderId ?? "board"}
          orders={orders}
          customers={customers}
          items={sellable}
          prices={prices}
          today={todayStr}
          canEdit={canEdit}
          showAmount={showAmount}
          initialOrderId={openOrderId}
        />
        <Pager
          total={boardTotal}
          page={boardPage.page}
          basePath="/orders"
          params={{ status: status === "active" ? null : status, region: region === "all" ? null : region, partner: partnerId === null ? null : String(partnerId), from: dueFrom, to: dueTo }}
        />
      </>
    );
  } else {
    const stage = pickParam(params.stage, LEAD_STAGE_FILTERS, "open");
    const region = pickParam(params.region, REGION_FILTERS, "all");
    const canEdit = can(user, "lead.edit");
    const [rows, customers, positions] = await Promise.all([
      listLeads({ stage, region }, { includeAmount: showAmount }),
      listCustomerOptions(),
      canEdit ? listPositionOptions() : Promise.resolve([]),
    ]);
    content = (
      <>
        <Form key={`${stage}|${region}`} action="/orders" className="mb-4 flex flex-wrap items-end gap-2" role="search">
          <input type="hidden" name="tab" value="leads" />
          <Select name="stage" defaultValue={stage} aria-label="진행 단계" className="w-auto">
            <option value="open">진행 중</option>
            <option value="all">단계 전체</option>
            {(["lead", "contact", "quote", "negotiation", "won", "lost"] as const).map((s) => (
              <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>
            ))}
          </Select>
          <Select name="region" defaultValue={region} aria-label="국내·해외" className="w-auto">
            <option value="all">국내·해외 전체</option>
            {PARTNER_REGIONS.map((r) => (
              <option key={r} value={r}>{PARTNER_REGION_LABELS[r]}</option>
            ))}
          </Select>
          <Button type="submit" variant="secondary">조회</Button>
          {stage !== "open" || region !== "all" ? <Link href="/orders?tab=leads" className={buttonClass("ghost")}>초기화</Link> : null}
        </Form>
        <LeadBoard rows={rows} customers={customers} positions={positions} canEdit={canEdit} showAmount={showAmount} />
      </>
    );
  }

  return (
    <>
      <PageHeader title="발주" description={`${formatKoreanDate(todayStr)} 기준`} actions={tab === "board" && canExport(user, "orders") ? <DownloadLink dataset="orders" label="이번 달 발주 내려받기(CSV)" /> : undefined} />
      <LinkTabs tabs={tabs} current={tab} basePath="/orders" />
      {content}
    </>
  );
}
