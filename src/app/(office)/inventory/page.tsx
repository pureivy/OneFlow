import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { Forbidden } from "@/components/ui/forbidden";
import { Input, Select } from "@/components/ui/input";
import { Pager } from "@/components/ui/pager";
import { PAGE_SIZE, parseDateParam, parsePageParam, parseTextParam, resolvePage } from "@/lib/paging";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { DownloadLink } from "@/modules/reports/components/download-link";
import { canExport } from "@/modules/reports/export";

import { ITEM_TYPES } from "@/db/schema";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { listOpenPurchaseLines } from "@/modules/finance/queries";
import { formatKoreanDate, today } from "@/lib/clock";
import { BomBoard } from "@/modules/inventory/components/bom-board";
import { MovementList } from "@/modules/inventory/components/movement-list";
import { OpeningForm } from "@/modules/inventory/components/opening-form";
import { ReceiptForm } from "@/modules/inventory/components/receipt-form";
import { ReceiptList } from "@/modules/inventory/components/receipt-list";
import { StockAlerts } from "@/modules/inventory/components/stock-alerts";
import { StockBoard } from "@/modules/inventory/components/stock-board";
import { StocktakeForm } from "@/modules/inventory/components/stocktake-form";
import { WarehouseStock } from "@/modules/inventory/components/warehouse-stock";
import { getLastSupplierId, getWarehouseStock, listPurchaseReceipts, listStocktakeRows, listSupplierOptions } from "@/modules/inventory/ops-queries";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import {
  getStockAlerts,
  getStockOverview,
  listBomItems,
  listItemBarcodeMap,
  listItemOptions,
  countMovements,
  listMovements,
  listWarehouseOptions,
} from "@/modules/inventory/queries";
import { idParam, pickParam } from "@/modules/master/filters";
import { ITEM_TYPE_LABELS } from "@/modules/master/labels";

export const metadata: Metadata = { title: "재고" };

const TAB_KEYS = ["stock", "warehouses", "receive", "stocktake", "opening", "alerts", "bom", "moves"] as const;
type TabKey = (typeof TAB_KEYS)[number];

/** 현재고·실사·입출고 내역의 조건 줄(품목 유형·창고, 입출고 내역은 기간·품목 검색도). 상태는 URL 에 둔다. */
function StockFilter({
  tab,
  itemType,
  warehouseId,
  warehouses,
  movement,
}: {
  tab: TabKey;
  itemType: string;
  warehouseId: number | null;
  warehouses: { id: number; name: string }[];
  movement?: { from: string | null; to: string | null; q: string | null };
}) {
  const filtered = itemType !== "all" || warehouseId !== null || Boolean(movement?.from || movement?.to || movement?.q);
  return (
    <Form key={`${tab}|${itemType}|${warehouseId}|${movement?.from}|${movement?.to}|${movement?.q}`} action="/inventory" className="mb-4 flex flex-wrap items-end gap-2" role="search" data-testid="stock-filter">
      <input type="hidden" name="tab" value={tab} />
      <Select name="type" defaultValue={itemType} aria-label="품목 유형" className="w-auto">
        <option value="all">유형 전체</option>
        {ITEM_TYPES.map((t) => (
          <option key={t} value={t}>{ITEM_TYPE_LABELS[t]}</option>
        ))}
      </Select>
      <Select name="warehouse" defaultValue={warehouseId === null ? "" : String(warehouseId)} aria-label="창고" className="w-auto">
        <option value="">창고 전체</option>
        {warehouses.map((w) => (
          <option key={w.id} value={w.id}>{w.name}</option>
        ))}
      </Select>
      {movement ? (
        <>
          <Input type="date" name="from" aria-label="시작일" defaultValue={movement.from ?? ""} className="w-40" />
          <Input type="date" name="to" aria-label="끝일" defaultValue={movement.to ?? ""} className="w-40" />
          <Input type="search" name="q" aria-label="품목 코드·이름" placeholder="품목 코드·이름" defaultValue={movement.q ?? ""} maxLength={50} className="w-48" />
        </>
      ) : null}
      <Button type="submit" variant="secondary">조회</Button>
      {filtered ? <Link href={`/inventory?tab=${tab}`} className={buttonClass("ghost")}>초기화</Link> : null}
    </Form>
  );
}

export default async function InventoryPage({ searchParams }: PageProps<"/inventory">) {
  const user = await requireOfficeUser();
  if (!can(user, "inventory.view")) return <Forbidden />;

  const params = await searchParams;
  const canOpening = can(user, "inventory.opening");
  const canReceive = can(user, "inventory.edit");
  const canStocktake = can(user, "inventory.adjust");
  const tabs: TabItem[] = [
    { key: "stock", label: "현재고" },
    { key: "warehouses", label: "창고별" },
    ...(canReceive ? [{ key: "receive", label: "구매 입고" }] : []),
    ...(canStocktake ? [{ key: "stocktake", label: "실사" }] : []),
    ...(canOpening ? [{ key: "opening", label: "기초재고 등록" }] : []),
    { key: "alerts", label: "주의 재고" },
    { key: "bom", label: "BOM" },
    { key: "moves", label: "입출고 내역" },
  ];
  const picked = pickTab(params.tab, TAB_KEYS, "stock");
  // 권한 없는 탭 주소로 들어오면 현재고를 보여 준다(등록 액션도 서버에서 다시 막는다).
  const denied = (picked === "opening" && !canOpening) || (picked === "receive" && !canReceive) || (picked === "stocktake" && !canStocktake);
  const tab: TabKey = denied ? "stock" : picked;
  const todayStr = await today();

  let content: React.ReactNode;
  if (tab === "stock" || tab === "moves" || tab === "stocktake") {
    const itemType = pickParam(params.type, ["all", ...ITEM_TYPES] as const, "all");
    const warehouseId = idParam(params.warehouse);
    const warehouses = await listWarehouseOptions();
    const filter = <StockFilter tab={tab} itemType={itemType} warehouseId={warehouseId} warehouses={warehouses} />;
    if (tab === "stock") {
      const showCost = can(user, "view_amount");
      const [rows, itemBarcodes] = await Promise.all([
        getStockOverview({ itemType, warehouseId }, todayStr, { includeCost: showCost }),
        listItemBarcodeMap(),
      ]);
      content = (
        <>
          {filter}
          <StockBoard
            rows={rows}
            warehouses={warehouses}
            itemBarcodes={itemBarcodes}
            permissions={{ canAdjust: can(user, "inventory.adjust"), canTransfer: can(user, "inventory.edit") }}
            showCost={showCost}
          />
        </>
      );
    } else if (tab === "stocktake") {
      const rows = await listStocktakeRows({ itemType, warehouseId }, todayStr);
      content = (
        <>
          {filter}
          <StocktakeForm key={`${itemType}|${warehouseId}`} rows={rows} />
        </>
      );
    } else {
      // 입출고 내역: 기간·품목 검색과 쪽 나누기(2026-12-04)
      const movementFilter = { itemType, warehouseId, from: parseDateParam(params.from), to: parseDateParam(params.to), q: parseTextParam(params.q) };
      const total = await countMovements(movementFilter);
      const { page, offset } = resolvePage(parsePageParam(params.page), total);
      const rows = await listMovements({ ...movementFilter, limit: PAGE_SIZE, offset });
      content = (
        <>
          <StockFilter tab={tab} itemType={itemType} warehouseId={warehouseId} warehouses={warehouses} movement={movementFilter} />
          <MovementList rows={rows} />
          <Pager
            total={total}
            page={page}
            basePath="/inventory"
            params={{ tab, type: itemType === "all" ? null : itemType, warehouse: warehouseId === null ? null : String(warehouseId), from: movementFilter.from, to: movementFilter.to, q: movementFilter.q }}
          />
        </>
      );
    }
  } else if (tab === "warehouses") {
    content = <WarehouseStock rows={await getWarehouseStock(todayStr)} />;
  } else if (tab === "receive") {
    const showCost = can(user, "view_amount");
    const [suppliers, lastSupplierId, items, warehouses, receipts, openPurchaseLines] = await Promise.all([
      listSupplierOptions(),
      getLastSupplierId(),
      listItemOptions(),
      listWarehouseOptions(),
      listPurchaseReceipts({ limit: 50 }, { includeCost: showCost }),
      listOpenPurchaseLines(),
    ]);
    content = (
      <div className="flex min-w-0 flex-col gap-8">
        <ReceiptForm openPurchaseLines={openPurchaseLines} suppliers={suppliers} lastSupplierId={lastSupplierId} items={items} warehouses={warehouses} showCost={showCost} today={todayStr} requestId={newPadRequestId()} />
        <section className="flex min-w-0 flex-col gap-2">
          <h2 className="text-base font-semibold text-ink">최근 구매 입고</h2>
          <ReceiptList rows={receipts} showCost={showCost} canCancel={can(user, "inventory.adjust")} />
        </section>
      </div>
    );
  } else if (tab === "opening") {
    const [items, warehouses] = await Promise.all([listItemOptions(), listWarehouseOptions()]);
    content = <OpeningForm items={items} warehouses={warehouses} showCost={can(user, "view_amount")} today={todayStr} />;
  } else if (tab === "alerts") {
    const alerts = await getStockAlerts(todayStr);
    content = <StockAlerts {...alerts} />;
  } else {
    const [rows, components] = await Promise.all([listBomItems(), listItemOptions()]);
    content = <BomBoard rows={rows} components={components} canEdit={can(user, "bom.edit")} />;
  }

  return (
    <>
      <PageHeader
        title="재고"
        description={`${formatKoreanDate(todayStr)} 기준`}
        actions={
          // 내려받기(M11): 현재고는 단가가 담겨 export.run, 입출고 내역은 금액이 없어 재고를 보는 사무 전원
          tab === "stock" && canExport(user, "stock") ? (
            <DownloadLink dataset="stock" />
          ) : tab === "moves" && canExport(user, "ledger") ? (
            <DownloadLink dataset="ledger" label="이번 달 입출고 내역 내려받기(CSV)" />
          ) : undefined
        }
      />
      <LinkTabs tabs={tabs} current={tab} basePath="/inventory" />
      {content}
    </>
  );
}
