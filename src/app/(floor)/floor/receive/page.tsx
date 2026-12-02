import type { Metadata } from "next";
import { requireFloorWorkerPage } from "@/lib/auth";
import { can } from "@/lib/authz";
import { today } from "@/lib/clock";
import { listOpenPurchaseLines } from "@/modules/finance/queries";
import { FloorReceive } from "@/modules/inventory/components/floor-receive";
import { getLastSupplierId, listSupplierOptions } from "@/modules/inventory/ops-queries";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import { listItemBarcodeMap, listItemOptions, listWarehouseOptions } from "@/modules/inventory/queries";

export const metadata: Metadata = { title: "입고" };

/** 패드 구매 입고. 작업자가 확인되지 않았으면 작업자 선택 화면으로 간다. */
export default async function FloorReceivePage() {
  const { user } = await requireFloorWorkerPage();
  if (!can(user, "floor.inventory")) {
    return <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted">이 단말에서는 입고를 등록할 수 없습니다.</p>;
  }
  const [suppliers, lastSupplierId, items, itemBarcodes, warehouses, todayStr, openPurchaseLines] = await Promise.all([
    listSupplierOptions(),
    getLastSupplierId(),
    listItemOptions(),
    listItemBarcodeMap(),
    listWarehouseOptions(),
    today(),
    listOpenPurchaseLines(),
  ]);
  return (
    <FloorReceive
      suppliers={suppliers}
      lastSupplierId={lastSupplierId}
      items={items}
      itemBarcodes={itemBarcodes}
      warehouses={warehouses}
      openPurchaseLines={openPurchaseLines}
      today={todayStr}
      requestId={newPadRequestId()}
    />
  );
}
