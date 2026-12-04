import type { Metadata } from "next";
import { Forbidden } from "@/components/ui/forbidden";
import { ListFilter } from "@/components/ui/list-filter";
import { Pager } from "@/components/ui/pager";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { AutoRefresh } from "@/hooks/use-auto-refresh";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { today } from "@/lib/clock";
import { PAGE_SIZE, parseDateParam, parsePageParam, resolvePage } from "@/lib/paging";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import { listItemOptions, listWarehouseOptions } from "@/modules/inventory/queries";
import { idParam } from "@/modules/master/filters";
import { listCustomerOptions } from "@/modules/orders/queries";
import { ShipmentBoard } from "@/modules/shipping/components/shipment-board";
import { countShipments, getShipment, listReturns, listShippableOrders, listShipments, SHIPMENT_LIST_LIMIT, type ShipmentFilter } from "@/modules/shipping/ship-queries";

export const metadata: Metadata = { title: "출고" };

const TAB_KEYS = ["plan", "done", "returns"] as const;

/**
 * 출고·물류(M9). "출고 계획" 탭은 진행 중인(계획·피킹 중) 출고와 계획 만들기, "출고 완료" 탭은 확정된 출고와 배송·명세서,
 * "반품·교환" 탭은 접수 → 입고 확인 → 검수 → 교환 출고다. ?sh=ID 로 그 출고의 패널이 열린다.
 * 조회는 사무 전원(shipment.view), 계획·배송·취소는 물류(shipment.plan), 반품·교환은 물류·영업(return.manage),
 * 명세서 금액과 PDF 는 view_amount. 출고 확정은 현장 패드(/floor/ship)에서 LOT 을 찍어 한다.
 */
export default async function ShipmentsPage({ searchParams }: PageProps<"/shipments">) {
  const user = await requireOfficeUser();
  if (!can(user, "shipment.view")) return <Forbidden />;

  const params = await searchParams;
  const tab = pickTab(params.tab, TAB_KEYS, "plan");
  const openId = idParam(params.sh);
  const [canPlan, canReturn, canViewAmount] = [can(user, "shipment.plan"), can(user, "return.manage"), can(user, "view_amount")];
  const todayStr = await today();
  const amount = { includeAmount: canViewAmount };

  // 출고 완료 탭: 확정일 기간·거래처 조건과 쪽 나누기(2026-12-04). 계획 탭은 진행 중인 것만이라 예정일순 그대로.
  const from = parseDateParam(params.from);
  const to = parseDateParam(params.to);
  const partnerId = idParam(params.partner);
  const doneFilter: ShipmentFilter = { view: "confirmed", confirmedFrom: from, confirmedTo: to, partnerId };
  const doneTotal = tab === "done" ? await countShipments(doneFilter) : 0;
  const donePage = resolvePage(parsePageParam(params.page), doneTotal);

  const [shipments, opened, returns, shippable, partners, items, warehouses, openCount, returnOpenCount, customers] = await Promise.all([
    tab === "returns" ? [] : tab === "plan" ? listShipments({ view: "open" }, todayStr, amount) : listShipments({ ...doneFilter, limit: PAGE_SIZE, offset: donePage.offset }, todayStr, amount),
    openId === null ? null : getShipment(openId, todayStr, amount),
    tab === "returns" ? listReturns() : [],
    canPlan ? listShippableOrders(todayStr) : [],
    canPlan ? listCustomerOptions() : [],
    canPlan ? listItemOptions() : [],
    canReturn ? listWarehouseOptions() : [],
    tab === "plan" ? null : countShipments({ view: "open" }),
    tab === "returns" ? null : listReturns().then((rows) => rows.filter((r) => r.status !== "inspected").length),
    tab === "done" ? (canPlan ? null : listCustomerOptions()) : null,
  ]);
  const customerOptions = (customers ?? partners).map((p) => ({ id: p.id, name: p.name }));
  const tabs: TabItem[] = [
    { key: "plan", label: "출고 계획", count: openCount ?? shipments.length },
    { key: "done", label: "출고 완료" },
    { key: "returns", label: "반품·교환", count: returnOpenCount ?? returns.filter((r) => r.status !== "inspected").length },
  ];

  return (
    <>
      <PageHeader title="출고" description="발주 잔량에서 출고계획을 세우고, 패드에서 LOT 을 찍어 확정합니다. 확정하면 재고가 빠지고 거래명세서가 만들어집니다." />
      <LinkTabs tabs={tabs} current={tab} basePath="/shipments" />
      {tab === "done" ? <ListFilter basePath="/shipments" hidden={{ tab: "done" }} period={{ from, to }} partner={{ value: partnerId, options: customerOptions }} /> : null}
      <ShipmentBoard
        tab={tab}
        shipments={shipments}
        limited={tab === "plan" && shipments.length >= SHIPMENT_LIST_LIMIT}
        opened={opened}
        openMissing={openId !== null && opened === null}
        returns={returns}
        shippable={shippable}
        partners={partners.map((p) => ({ id: p.id, code: p.code, name: p.name }))}
        items={items.map((i) => ({ id: i.id, code: i.code, name: i.name, unit: i.unit }))}
        warehouses={warehouses}
        canPlan={canPlan}
        canReturn={canReturn}
        canViewAmount={canViewAmount}
        today={todayStr}
        requestIds={{ shipment: newPadRequestId(), salesReturn: newPadRequestId() }}
        listParams={tab === "done" ? { from, to, partner: partnerId === null ? null : String(partnerId) } : {}}
        listPage={tab === "done" ? donePage.page : 1}
        canCancelSale={can(user, "finance.edit") && canViewAmount}
      />
      {tab === "done" ? <Pager total={doneTotal} page={donePage.page} basePath="/shipments" params={{ tab: "done", from, to, partner: partnerId === null ? null : String(partnerId) }} /> : null}
      <AutoRefresh />
    </>
  );
}
