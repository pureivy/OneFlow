"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ItemType } from "@/db/schema";
import { FloorButton, floorButtonClass } from "@/components/ui/floor-button";
import { useScanner } from "@/hooks/use-scanner";
import { formatQty } from "@/lib/decimal";
import type { OpenPurchaseLine } from "@/modules/finance/queries";
import { ITEM_TYPE_LABELS } from "@/modules/master/labels";
import { floorReceiveAction, type FloorReceiveData } from "../floor-actions";
import type { ItemOption, WarehouseOption } from "../queries";
import { isExpiredOn, parseScan, suggestExpiresOn } from "../scan";
import { FloorKeypad, FloorMessage } from "./floor-keypad";

type Supplier = { id: number; code: string; name: string };
type Step = "supplier" | "item" | "qty" | "detail" | "done";

const ITEMS_PER_PAGE = 8;
/** 소비기한·제조일자·공급처 LOT 을 묻지 않는 품목 유형(포장재·박스). LOT 은 자동으로 만들어진다. */
const NO_DATE_TYPES: readonly ItemType[] = ["packaging"];

/**
 * 패드 구매 입고: 공급처(직전 값이 기본) → 품목(스캔 또는 선택) → 수량 키패드 → 날짜·창고 → 확정.
 * 진행 중인 구매발주가 있으면 품목 단계 위쪽에 발주 줄이 나온다: 고르면 공급처·품목이 채워지고 그 발주로 입고된다
 * (단가는 화면에 없다. 서버가 발주 줄에서 읽는다).
 * 요청 번호는 서버가 발급하고, 확정이 성공한 뒤에만 다음 번호로 바꾼다(두 번 눌러도 한 번만 입고된다).
 */
export function FloorReceive({
  suppliers,
  lastSupplierId,
  items,
  itemBarcodes,
  warehouses,
  openPurchaseLines,
  today,
  requestId: initialRequestId,
}: {
  openPurchaseLines: OpenPurchaseLine[];
  suppliers: Supplier[];
  lastSupplierId: number | null;
  items: ItemOption[];
  itemBarcodes: Record<string, number>;
  warehouses: WarehouseOption[];
  today: string;
  requestId: string;
}) {
  const router = useRouter();
  const defaultSupplier = suppliers.find((s) => s.id === lastSupplierId) ?? (suppliers.length === 1 ? suppliers[0] : null);
  const [supplier, setSupplier] = React.useState<Supplier | null>(defaultSupplier);
  const [step, setStep] = React.useState<Step>(defaultSupplier ? "item" : "supplier");
  const [item, setItem] = React.useState<ItemOption | null>(null);
  const [poLine, setPoLine] = React.useState<OpenPurchaseLine | null>(null);
  const [typeFilter, setTypeFilter] = React.useState<ItemType | "all">("all");
  const [page, setPage] = React.useState(0);
  const [qty, setQty] = React.useState("");
  const [manufacturedOn, setManufacturedOn] = React.useState("");
  const [expiresOn, setExpiresOn] = React.useState("");
  const [expiresTouched, setExpiresTouched] = React.useState(false);
  const [supplierLotNo, setSupplierLotNo] = React.useState("");
  const [warehouseId, setWarehouseId] = React.useState<number | null>(warehouses.length === 1 ? warehouses[0].id : null);
  const [requestId, setRequestId] = React.useState(initialRequestId);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<FloorReceiveData | null>(null);
  const [pending, startTransition] = React.useTransition();

  const needsDates = item !== null && !NO_DATE_TYPES.includes(item.itemType);

  const chooseItem = (next: ItemOption, fromPo: OpenPurchaseLine | null = null) => {
    setItem(next);
    setPoLine(fromPo);
    setQty("");
    setManufacturedOn("");
    setExpiresOn("");
    setExpiresTouched(false);
    setSupplierLotNo("");
    setError(null);
    setStep("qty");
  };

  useScanner(
    (code) => {
      const scan = parseScan(code);
      if (scan.kind === "lot") return setError("LOT 라벨입니다. 입고할 품목의 바코드를 찍어 주세요.");
      const found = scan.kind === "item" ? items.find((i) => i.id === itemBarcodes[scan.barcode]) : undefined;
      if (!found) return setError(`등록되지 않은 바코드입니다: ${code}`);
      chooseItem(found);
    },
    { enabled: step === "item" },
  );

  const changeManufactured = (value: string) => {
    setManufacturedOn(value);
    if (!expiresTouched) setExpiresOn(suggestExpiresOn(value || null, item?.shelfLifeDays ?? null) ?? "");
  };

  const submit = () => {
    if (!supplier || !item || warehouseId === null) return;
    const formData = new FormData();
    formData.set("requestId", requestId);
    formData.set("partnerId", String(supplier.id));
    formData.set("itemId", String(item.id));
    formData.set("warehouseId", String(warehouseId));
    formData.set("qty", qty);
    formData.set("manufacturedOn", needsDates ? manufacturedOn : "");
    formData.set("expiresOn", needsDates ? expiresOn : "");
    formData.set("supplierLotNo", needsDates ? supplierLotNo : "");
    formData.set("purchaseOrderLineId", poLine ? String(poLine.lineId) : "");
    setError(null);
    startTransition(async () => {
      const result = await floorReceiveAction(null, formData);
      if (!result.ok) {
        setError(result.fieldErrors ? (Object.values(result.fieldErrors)[0]?.[0] ?? result.error) : result.error);
        return;
      }
      if (result.data) {
        setRequestId(result.data.nextRequestId);
        setDone(result.data);
      }
      setStep("done");
      router.refresh();
    });
  };

  const again = () => {
    setItem(null);
    setPoLine(null);
    setQty("");
    setDone(null);
    setError(null);
    setStep("item");
  };

  if (suppliers.length === 0 || items.length === 0 || warehouses.length === 0) {
    return (
      <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted" data-testid="receive-empty">
        입고하려면 기준정보에 사용 중인 매입처·품목·창고가 먼저 있어야 합니다. 사무실에 알려 주세요.
      </p>
    );
  }

  const summary = (
    <dl className="mb-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-xl border border-line bg-surface p-4 text-xl" data-testid="receive-summary">
      <dt className="text-muted">공급처</dt>
      <dd className="truncate font-semibold text-ink">{supplier?.name ?? "선택 안 함"}</dd>
      {item ? (
        <>
          <dt className="text-muted">품목</dt>
          <dd className="truncate font-semibold text-ink">{item.name}</dd>
        </>
      ) : null}
      {item && poLine ? (
        <>
          <dt className="text-muted">구매발주</dt>
          <dd className="truncate font-semibold tabular-nums text-ink" data-testid="receive-po">{poLine.poNo} · 잔량 {formatQty(poLine.remainingQty)} {poLine.unit}</dd>
        </>
      ) : null}
      {item && qty !== "" && step !== "qty" ? (
        <>
          <dt className="text-muted">수량</dt>
          <dd className="font-semibold tabular-nums text-ink">{qty} {item.unit}</dd>
        </>
      ) : null}
    </dl>
  );

  if (step === "supplier") {
    return (
      <section aria-labelledby="receive-heading" data-testid="receive-step-supplier">
        <h1 id="receive-heading" className="mb-4 text-2xl font-semibold text-ink">입고: 공급처 선택</h1>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {suppliers.map((s) => (
            <li key={s.id}>
              <FloorButton
                variant={supplier?.id === s.id ? "primary" : "secondary"}
                className="min-h-24 w-full text-2xl"
                onClick={() => {
                  setSupplier(s);
                  setStep("item");
                }}
              >
                {s.name}
              </FloorButton>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (step === "item") {
    const filtered = items.filter((i) => typeFilter === "all" || i.itemType === typeFilter);
    const pages = Math.max(1, Math.ceil(filtered.length / ITEMS_PER_PAGE));
    const current = Math.min(page, pages - 1);
    const types = [...new Set(items.map((i) => i.itemType))];
    // 고른 공급처의 발주 줄을 먼저, 그 밖의 공급처 것은 뒤에(고르면 공급처도 함께 바뀐다). 화면이 길어지지 않게 6개까지.
    const poTiles = openPurchaseLines
      .flatMap((line) => {
        const option = items.find((i) => i.id === line.itemId);
        return option ? [{ line, option }] : [];
      })
      .sort((a, b) => Number(b.line.partnerId === supplier?.id) - Number(a.line.partnerId === supplier?.id))
      .slice(0, 6);
    return (
      <section aria-labelledby="receive-heading" data-testid="receive-step-item">
        <h1 id="receive-heading" className="mb-4 text-2xl font-semibold text-ink">입고: 품목</h1>
        {summary}
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FloorButton variant="secondary" onClick={() => setStep("supplier")}>공급처 바꾸기</FloorButton>
          <p className="text-xl text-muted">품목 바코드를 찍거나 아래에서 골라 주세요.</p>
        </div>
        {error ? <div className="mb-4"><FloorMessage tone="danger">{error}</FloorMessage></div> : null}
        {poTiles.length > 0 ? (
          <div className="mb-6" data-testid="receive-po-lines">
            <h2 className="mb-2 text-xl font-medium text-ink">구매발주에서 고르기</h2>
            <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {poTiles.map(({ line, option }) => (
                <li key={line.lineId}>
                  <FloorButton
                    variant="secondary"
                    className="min-h-24 w-full flex-col gap-1 py-3 text-2xl"
                    data-testid="receive-po-tile"
                    onClick={() => {
                      setSupplier({ id: line.partnerId, code: "", name: line.partnerName });
                      chooseItem(option, line);
                    }}
                  >
                    <span className="max-w-full truncate">{line.itemName} · 잔량 {formatQty(line.remainingQty)} {line.unit}</span>
                    <span className="max-w-full truncate text-base font-normal text-muted">{line.poNo} · {line.partnerName}</span>
                  </FloorButton>
                </li>
              ))}
            </ul>
            <h2 className="mt-6 text-xl font-medium text-ink">발주 없이 입고</h2>
          </div>
        ) : null}
        <div className="mb-4 flex flex-wrap gap-3" role="group" aria-label="품목 유형">
          <FloorButton variant={typeFilter === "all" ? "primary" : "secondary"} aria-pressed={typeFilter === "all"} onClick={() => { setTypeFilter("all"); setPage(0); }}>전체</FloorButton>
          {types.map((t) => (
            <FloorButton key={t} variant={typeFilter === t ? "primary" : "secondary"} aria-pressed={typeFilter === t} onClick={() => { setTypeFilter(t); setPage(0); }}>
              {ITEM_TYPE_LABELS[t]}
            </FloorButton>
          ))}
        </div>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {filtered.slice(current * ITEMS_PER_PAGE, (current + 1) * ITEMS_PER_PAGE).map((i) => (
            <li key={i.id}>
              <FloorButton variant="secondary" className="min-h-24 w-full flex-col gap-1 py-3 text-2xl" data-testid="receive-item-tile" onClick={() => chooseItem(i)}>
                <span className="max-w-full truncate">{i.name}</span>
                <span className="text-base font-normal text-muted">{i.code} · {ITEM_TYPE_LABELS[i.itemType]}</span>
              </FloorButton>
            </li>
          ))}
        </ul>
        {pages > 1 ? (
          <div className="mt-4 flex items-center justify-between gap-3">
            <FloorButton variant="secondary" disabled={current === 0} onClick={() => setPage(current - 1)}>이전</FloorButton>
            <p className="text-xl tabular-nums text-muted">{current + 1} / {pages}</p>
            <FloorButton variant="secondary" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>다음</FloorButton>
          </div>
        ) : null}
      </section>
    );
  }

  if (step === "qty" && item) {
    return (
      <section aria-labelledby="receive-heading" className="mx-auto w-full max-w-md" data-testid="receive-step-qty">
        <h1 id="receive-heading" className="mb-4 text-2xl font-semibold text-ink">입고: 수량</h1>
        {summary}
        <p className="mb-4 flex min-h-20 items-center justify-end gap-3 rounded-xl border-2 border-line bg-surface px-4 text-4xl font-semibold tabular-nums text-ink" data-testid="receive-qty" aria-live="polite">
          {qty === "" ? <span className="text-faint">0</span> : qty}
          <span className="text-2xl font-normal text-muted">{item.unit}</span>
        </p>
        <FloorKeypad value={qty} onChange={setQty} />
        <div className="mt-4 grid grid-cols-2 gap-3">
          <FloorButton variant="secondary" onClick={() => setStep("item")}>품목 다시</FloorButton>
          <FloorButton disabled={/^[0.]*$/.test(qty)} onClick={() => setStep("detail")}>다음</FloorButton>
        </div>
      </section>
    );
  }

  if (step === "detail" && item) {
    const expired = isExpiredOn(expiresOn, today);
    return (
      <section aria-labelledby="receive-heading" data-testid="receive-step-detail">
        <h1 id="receive-heading" className="mb-4 text-2xl font-semibold text-ink">입고: 확인</h1>
        {summary}
        {needsDates ? (
          <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <label htmlFor="receive-manufactured" className="text-xl font-medium text-ink">제조일자</label>
              <div className="flex gap-3">
                <input
                  id="receive-manufactured"
                  type="date"
                  max={today}
                  value={manufacturedOn}
                  onChange={(e) => changeManufactured(e.target.value)}
                  className="min-h-16 min-w-0 flex-1 rounded-xl border-2 border-line bg-surface px-4 text-xl text-ink"
                />
                <FloorButton variant="secondary" onClick={() => changeManufactured(today)}>오늘</FloorButton>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <label htmlFor="receive-expires" className="text-xl font-medium text-ink">소비기한</label>
              <input
                id="receive-expires"
                type="date"
                value={expiresOn}
                onChange={(e) => {
                  setExpiresOn(e.target.value);
                  setExpiresTouched(e.target.value !== "");
                }}
                className="min-h-16 w-full rounded-xl border-2 border-line bg-surface px-4 text-xl text-ink"
              />
              <p className="text-base text-muted">
                {item.shelfLifeDays === null ? "이 품목은 소비기한 기준일수가 없습니다. 필요하면 직접 넣어 주세요." : `제조일자를 넣으면 ${item.shelfLifeDays}일 뒤로 자동 계산합니다. 고칠 수 있습니다.`}
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:col-span-2">
              <label htmlFor="receive-supplier-lot" className="text-xl font-medium text-ink">공급처 LOT 번호 (없으면 비워 두세요)</label>
              <input
                id="receive-supplier-lot"
                value={supplierLotNo}
                onChange={(e) => setSupplierLotNo(e.target.value)}
                maxLength={50}
                autoComplete="off"
                className="min-h-16 w-full rounded-xl border-2 border-line bg-surface px-4 text-xl text-ink"
              />
            </div>
          </div>
        ) : (
          <p className="mb-4 rounded-xl bg-subtle px-4 py-3 text-xl text-muted" data-testid="receive-no-dates">포장재는 날짜와 공급처 LOT 을 넣지 않습니다. LOT 번호는 자동으로 붙습니다.</p>
        )}
        {expired ? <div className="mb-4"><FloorMessage tone="danger">소비기한이 이미 지났습니다. 그대로 입고하면 가용재고에 들어가지 않습니다.</FloorMessage></div> : null}

        <h2 className="mb-2 text-xl font-medium text-ink">창고</h2>
        <ul className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="receive-warehouses">
          {warehouses.map((w) => (
            <li key={w.id}>
              <FloorButton variant={warehouseId === w.id ? "primary" : "secondary"} aria-pressed={warehouseId === w.id} className="w-full" onClick={() => setWarehouseId(w.id)}>
                {w.name}
              </FloorButton>
            </li>
          ))}
        </ul>

        {error ? <div className="mb-4"><FloorMessage tone="danger">{error}</FloorMessage></div> : null}
        <div className="grid grid-cols-2 gap-3">
          <FloorButton variant="secondary" disabled={pending} onClick={() => setStep("qty")}>수량 다시</FloorButton>
          <FloorButton disabled={pending || warehouseId === null} aria-busy={pending} onClick={submit} data-testid="receive-confirm">
            {pending ? "입고 중…" : "입고 확정"}
          </FloorButton>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="receive-heading" data-testid="receive-step-done">
      <h1 id="receive-heading" className="mb-4 text-2xl font-semibold text-ink">입고 완료</h1>
      <FloorMessage tone="success">
        {item?.name} {qty} {item?.unit} 을 입고했습니다.
      </FloorMessage>
      {done ? (
        <dl className="my-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-xl border border-line bg-surface p-4 text-xl">
          <dt className="text-muted">입고 번호</dt>
          <dd className="font-semibold tabular-nums text-ink" data-testid="receive-receipt-no">{done.receiptNo}</dd>
          <dt className="text-muted">LOT 번호</dt>
          <dd className="font-semibold tabular-nums break-all text-ink" data-testid="receive-lot-no">{done.lotNo}</dd>
          <dt className="text-muted">라벨 번호</dt>
          <dd className="font-semibold tabular-nums text-ink" data-testid="receive-label">{done.labelBarcode}</dd>
        </dl>
      ) : null}
      <p className="mb-4 text-xl text-muted">LOT 라벨은 사무실의 라벨 화면에서 인쇄합니다.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FloorButton onClick={again}>계속 입고</FloorButton>
        <Link href="/floor" data-floor-button="" className={floorButtonClass("secondary")}>현장 홈</Link>
      </div>
    </section>
  );
}
