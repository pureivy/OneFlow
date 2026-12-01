import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { Forbidden } from "@/components/ui/forbidden";
import { Select } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { ITEM_TYPES } from "@/db/schema";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, today } from "@/lib/clock";
import { BomBoard } from "@/modules/inventory/components/bom-board";
import { MovementList } from "@/modules/inventory/components/movement-list";
import { OpeningForm } from "@/modules/inventory/components/opening-form";
import { StockAlerts } from "@/modules/inventory/components/stock-alerts";
import { StockBoard } from "@/modules/inventory/components/stock-board";
import {
  getStockAlerts,
  getStockOverview,
  listBomItems,
  listItemBarcodeMap,
  listItemOptions,
  listMovements,
  listWarehouseOptions,
} from "@/modules/inventory/queries";
import { idParam, pickParam } from "@/modules/master/filters";
import { ITEM_TYPE_LABELS } from "@/modules/master/labels";

export const metadata: Metadata = { title: "재고" };

const TAB_KEYS = ["stock", "opening", "alerts", "bom", "moves"] as const;
type TabKey = (typeof TAB_KEYS)[number];

/** 현재고·입출고 내역의 조건 줄(품목 유형·창고). 상태는 URL 에 둔다. */
function StockFilter({ tab, itemType, warehouseId, warehouses }: { tab: TabKey; itemType: string; warehouseId: number | null; warehouses: { id: number; name: string }[] }) {
  const filtered = itemType !== "all" || warehouseId !== null;
  return (
    <Form key={`${tab}|${itemType}|${warehouseId}`} action="/inventory" className="mb-4 flex flex-wrap items-end gap-2" role="search">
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
  const tabs: TabItem[] = [
    { key: "stock", label: "현재고" },
    ...(canOpening ? [{ key: "opening", label: "기초재고 등록" }] : []),
    { key: "alerts", label: "주의 재고" },
    { key: "bom", label: "BOM" },
    { key: "moves", label: "입출고 내역" },
  ];
  const picked = pickTab(params.tab, TAB_KEYS, "stock");
  // 권한 없는 탭 주소로 들어오면 현재고를 보여 준다(등록 액션도 서버에서 다시 막는다).
  const tab: TabKey = picked === "opening" && !canOpening ? "stock" : picked;
  const todayStr = await today();

  let content: React.ReactNode;
  if (tab === "stock" || tab === "moves") {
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
    } else {
      const rows = await listMovements({ itemType, warehouseId, limit: 200 });
      content = (
        <>
          {filter}
          <MovementList rows={rows} />
          {rows.length === 200 ? <p className="mt-2 text-sm text-muted">최근 200건만 보여 줍니다. 조건을 좁혀 조회해 주세요.</p> : null}
        </>
      );
    }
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
      <PageHeader title="재고" description={`${formatKoreanDate(todayStr)} 기준`} />
      <LinkTabs tabs={tabs} current={tab} basePath="/inventory" />
      {content}
    </>
  );
}
