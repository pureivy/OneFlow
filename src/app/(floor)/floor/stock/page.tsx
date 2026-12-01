import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { floorButtonClass } from "@/components/ui/floor-button";
import { requireFloorWorkerPage } from "@/lib/auth";
import { can } from "@/lib/authz";
import { today } from "@/lib/clock";
import { getDb } from "@/lib/db";
import { formatQty } from "@/lib/decimal";
import { FloorCodeEntry, FloorLotOps, FloorScanRedirect } from "@/modules/inventory/components/floor-stock";
import { LOT_STATE_LABELS, LOT_STATE_TONES } from "@/modules/inventory/labels";
import { SCRAP_APPROVE_PERMISSION } from "@/modules/inventory/operations";
import { getLotDetail, listItemLots } from "@/modules/inventory/ops-queries";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import { listWarehouseOptions, resolveScan } from "@/modules/inventory/queries";
import { listApprovers } from "@/modules/org/approver-pin";

export const metadata: Metadata = { title: "재고 조회" };

function expiryText(expiresOn: string | null, daysToExpiry: number | null): string {
  if (expiresOn === null || daysToExpiry === null) return "없음";
  if (daysToExpiry < 0) return `${expiresOn} (${-daysToExpiry}일 지남)`;
  return `${expiresOn} (${daysToExpiry === 0 ? "오늘까지" : `${daysToExpiry}일 남음`})`;
}

const BackLink = () => (
  <Link href="/floor/stock" data-floor-button="" className={floorButtonClass("secondary")}>다른 LOT 조회</Link>
);

/**
 * 패드 재고 조회. 상태는 주소(?code=라벨 또는 품목 바코드)에 둔다.
 * - LOT 라벨 → LOT 정보와 창고별 수량, 이동·조정·폐기
 * - 품목 바코드 → 그 품목의 LOT 목록(먼저 써야 할 순서)
 */
export default async function FloorStockPage({ searchParams }: PageProps<"/floor/stock">) {
  const { user, worker } = await requireFloorWorkerPage();
  const params = await searchParams;
  const code = (Array.isArray(params.code) ? params.code[0] : params.code)?.trim() ?? "";
  const heading = <h1 className="mb-4 text-2xl font-semibold text-ink">재고 조회</h1>;

  if (code === "") {
    return (
      <>
        {heading}
        <FloorScanRedirect />
        <p className="mb-4 text-xl text-muted">LOT 라벨이나 품목 바코드를 찍어 주세요. 찍히지 않으면 라벨 아래 숫자를 넣어 조회합니다.</p>
        <FloorCodeEntry />
      </>
    );
  }

  const todayStr = await today();
  const scan = await resolveScan(code);

  if (scan.kind === "item") {
    const stock = await listItemLots(scan.itemId, todayStr);
    const lots = stock?.lots ?? [];
    return (
      <>
        {heading}
        <FloorScanRedirect />
        <div className="mb-4 rounded-xl border border-line bg-surface p-4" data-testid="stock-item">
          <p className="text-2xl font-semibold text-ink">{scan.itemName}</p>
          <p className="text-xl text-muted">
            {scan.itemCode}
            {stock ? ` · 현재고 ${formatQty(stock.total)} ${stock.unit} · 가용 ${formatQty(stock.available)} ${stock.unit}` : ""}
          </p>
        </div>
        {lots.length === 0 ? (
          <p className="mb-4 rounded-xl border border-line bg-surface p-6 text-xl text-muted" data-testid="stock-item-empty">이 품목은 재고가 없습니다.</p>
        ) : (
          <>
            <p className="mb-2 text-xl text-muted">먼저 써야 할 순서입니다(소비기한 → 제조일자). LOT 을 누르면 이동·조정·폐기를 할 수 있습니다.</p>
            <ul className="mb-4 flex flex-col gap-3" data-testid="stock-item-lots">
              {lots.map((l) => (
                <li key={l.lotId}>
                  {l.labelBarcode ? (
                    <Link href={`/floor/stock?code=${l.labelBarcode}`} data-floor-button="" className={floorButtonClass("secondary", "h-auto w-full flex-wrap justify-between gap-x-4 gap-y-1 py-3 text-left")}>
                      <span className="min-w-0 break-all tabular-nums">{l.lotNo}</span>
                      <span className="flex flex-wrap items-center gap-3 text-lg font-normal">
                        <Badge tone={LOT_STATE_TONES[l.state]} className="text-base">{LOT_STATE_LABELS[l.state]}</Badge>
                        <span>소비기한 {l.expiresOn ?? "없음"}</span>
                        <span className="font-semibold tabular-nums">{formatQty(l.qty)} {stock?.unit}</span>
                      </span>
                    </Link>
                  ) : (
                    <p className="rounded-xl border border-line bg-surface p-4 text-xl text-ink">{l.lotNo} · {formatQty(l.qty)} {stock?.unit}</p>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <BackLink />
      </>
    );
  }

  const lot = scan.kind === "lot" ? await getLotDetail(scan.lotId, todayStr) : null;
  if (!lot) {
    return (
      <>
        {heading}
        <FloorScanRedirect />
        <p role="alert" className="mb-4 rounded-xl bg-danger-soft px-4 py-3 text-xl text-danger" data-testid="stock-unknown">
          등록되지 않은 번호입니다: {code}
        </p>
        <FloorCodeEntry />
      </>
    );
  }

  const canOperate = can(user, "floor.inventory");
  const [warehouses, approvers] = canOperate ? await Promise.all([listWarehouseOptions(), listApprovers(getDb(), SCRAP_APPROVE_PERMISSION, { excludeEmployeeId: worker.employeeId })]) : [[], []];
  return (
    <>
      {heading}
      <div className="mb-4 rounded-xl border border-line bg-surface p-4" data-testid="stock-lot">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 text-2xl font-semibold break-words text-ink">{lot.itemName}</p>
          <Badge tone={LOT_STATE_TONES[lot.state]} className="text-lg" data-testid="stock-lot-state">{LOT_STATE_LABELS[lot.state]}</Badge>
        </div>
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xl">
          <dt className="text-muted">LOT 번호</dt>
          <dd className="font-semibold tabular-nums break-all text-ink" data-testid="stock-lot-no">{lot.lotNo}</dd>
          <dt className="text-muted">제조일자</dt>
          <dd className="tabular-nums text-ink">{lot.manufacturedOn ?? "없음"}</dd>
          <dt className="text-muted">소비기한</dt>
          <dd className="tabular-nums text-ink">{expiryText(lot.expiresOn, lot.daysToExpiry)}</dd>
          {lot.supplierLotNo ? (
            <>
              <dt className="text-muted">공급처 LOT</dt>
              <dd className="break-all text-ink">{lot.supplierLotNo}</dd>
            </>
          ) : null}
          <dt className="text-muted">현재고</dt>
          <dd className="font-semibold tabular-nums text-ink" data-testid="stock-lot-qty">{formatQty(lot.qty)} {lot.unit}</dd>
        </dl>
        {lot.warehouses.length > 0 ? (
          <ul className="mt-3 flex flex-wrap gap-3" data-testid="stock-lot-warehouses">
            {lot.warehouses.map((w) => (
              <li key={w.warehouseId} className="rounded-lg bg-subtle px-3 py-2 text-lg text-ink">
                {w.warehouseName} <span className="font-semibold tabular-nums">{formatQty(w.qty)} {lot.unit}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {canOperate ? (
        <FloorLotOps key={lot.lotId} lot={lot} warehouses={warehouses} approvers={approvers} requestId={newPadRequestId()} />
      ) : (
        <FloorScanRedirect />
      )}
      <div className="mt-6">
        <BackLink />
      </div>
    </>
  );
}
