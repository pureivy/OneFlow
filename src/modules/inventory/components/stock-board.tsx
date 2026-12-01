"use client";

import * as React from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useScanner } from "@/hooks/use-scanner";
import type { ActionResult } from "@/lib/action";
import { formatAmount, formatQty } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection } from "@/modules/master/components/master-parts";
import { ITEM_TYPE_LABELS } from "@/modules/master/labels";
import { adjustStockAction, changeLotStatusAction, scrapStockAction, transferStockAction } from "../actions";
import { LOT_STATE_LABELS, LOT_STATE_TONES, LOT_STATUS_LABELS, LOT_STATUS_TARGETS } from "../labels";
import type { StockItemRow, StockLotRow, WarehouseOption } from "../queries";
import { parseScan } from "../scan";

type Permissions = { canAdjust: boolean; canTransfer: boolean };

function expiryText(lot: StockLotRow): string {
  if (lot.expiresOn === null) return "";
  if (lot.daysToExpiry === null) return lot.expiresOn;
  if (lot.daysToExpiry < 0) return `${lot.expiresOn} (${-lot.daysToExpiry}일 지남)`;
  return `${lot.expiresOn} (${lot.daysToExpiry}일 남음)`;
}

/**
 * 현재고: 품목별 합계 → 행을 누르면 LOT 이 펼쳐지고 → LOT 을 누르면 옆 패널에서 상태 변경·조정·이동·폐기.
 * 수량을 직접 고치는 칸은 없다. 모든 변경은 사유와 함께 원장에 한 줄을 더한다.
 * 스캐너로 LOT 라벨을 찍으면 그 LOT 의 패널이 열리고, 품목 바코드를 찍으면 그 품목이 펼쳐진다.
 */
export function StockBoard({
  rows,
  warehouses,
  itemBarcodes,
  permissions,
  showCost,
}: {
  rows: StockItemRow[];
  warehouses: WarehouseOption[];
  itemBarcodes: Record<string, number>;
  permissions: Permissions;
  showCost: boolean;
}) {
  const toast = useToast();
  const [expanded, setExpanded] = React.useState<ReadonlySet<number>>(new Set());
  const [panel, setPanel] = React.useState<{ lotId: number; nonce: number } | null>(null);

  const toggle = (itemId: number) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  const openLot = React.useCallback((lotId: number) => setPanel((p) => ({ lotId, nonce: (p?.nonce ?? 0) + 1 })), []);
  const close = React.useCallback(() => setPanel(null), []);

  let selected: { item: StockItemRow; lot: StockLotRow } | null = null;
  if (panel) {
    for (const item of rows) {
      const lot = item.lots.find((l) => l.lotId === panel.lotId);
      if (lot) selected = { item, lot };
    }
  }

  useScanner(
    React.useCallback(
      (code: string) => {
        const scan = parseScan(code);
        if (scan.kind === "lot") {
          const owner = rows.find((r) => r.lots.some((l) => l.lotId === scan.lotId && l.labelBarcode === scan.barcode));
          if (!owner) return toast.error(`LOT 라벨 ${scan.barcode} 의 재고가 이 목록에 없습니다.`);
          setExpanded((current) => new Set(current).add(owner.itemId));
          return openLot(scan.lotId);
        }
        if (scan.kind === "item") {
          const itemId = itemBarcodes[scan.barcode];
          const owner = itemId === undefined ? undefined : rows.find((r) => r.itemId === itemId);
          if (!owner) return toast.error(`바코드 ${scan.barcode} 에 해당하는 품목이 이 목록에 없습니다.`);
          setExpanded((current) => new Set(current).add(owner.itemId));
          document.getElementById(`stock-item-${owner.itemId}`)?.scrollIntoView({ block: "center" });
          return;
        }
        toast.error("읽을 수 없는 바코드입니다.");
      },
      [rows, itemBarcodes, openLot, toast],
    ),
    { enabled: panel === null },
  );

  if (rows.length === 0) {
    return <EmptyState title="조건에 맞는 재고가 없습니다" description="품목 유형이나 창고 조건을 바꿔 보세요. 재고가 처음이라면 기초재고를 등록합니다." />;
  }

  return (
    <>
      <Table data-testid="stock-table">
        <THead>
          <tr>
            <TH>코드</TH><TH>품목</TH><TH>유형</TH>
            <TH numeric>현재고</TH><TH numeric>가용</TH><TH numeric>보류·만료</TH><TH numeric>안전재고</TH><TH>LOT</TH>
          </tr>
        </THead>
        <TBody>
          {rows.map((r) => {
            const isOpen = expanded.has(r.itemId);
            return (
              <React.Fragment key={r.itemId}>
                <TR id={`stock-item-${r.itemId}`} data-testid={`stock-row-${r.code}`} className={r.lotCount > 0 ? "cursor-pointer" : undefined} onClick={r.lotCount > 0 ? () => toggle(r.itemId) : undefined}>
                  <TD className="tabular-nums">{r.code}</TD>
                  <TD>
                    {r.lotCount > 0 ? (
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggle(r.itemId);
                        }}
                        className="inline-flex items-center gap-1 rounded-sm text-left font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                      >
                        {isOpen ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="size-4 shrink-0" aria-hidden="true" />}
                        {r.name}
                      </button>
                    ) : (
                      <span className="pl-5 text-ink">{r.name}</span>
                    )}
                  </TD>
                  <TD>{ITEM_TYPE_LABELS[r.itemType]}</TD>
                  <TD numeric className="font-medium" data-testid="stock-total">{formatQty(r.total)} {r.unit}</TD>
                  <TD numeric data-testid="stock-available">{formatQty(r.available)}</TD>
                  <TD numeric data-testid="stock-unavailable">{Number(r.unavailable) === 0 ? "" : <span className="text-warning">{formatQty(r.unavailable)}</span>}</TD>
                  <TD numeric>
                    {Number(r.safetyStock) === 0 ? "" : formatQty(r.safetyStock)}
                    {r.belowSafety ? <Badge tone="danger" className="ml-1.5">부족</Badge> : null}
                  </TD>
                  <TD data-testid="stock-lot-count">{r.lotCount === 0 ? <span className="text-faint">없음</span> : `LOT ${r.lotCount}개`}</TD>
                </TR>
                {isOpen ? (
                  <tr>
                    <td colSpan={8} className="bg-subtle/50 px-3 py-3">
                      <Table data-testid={`lot-table-${r.code}`}>
                        <THead>
                          <tr>
                            <TH>LOT 번호</TH><TH>제조일자</TH><TH>소비기한</TH><TH>상태</TH>
                            <TH numeric>수량</TH><TH>창고</TH>{showCost ? <TH numeric>단가</TH> : null}
                          </tr>
                        </THead>
                        <TBody>
                          {r.lots.map((l) => (
                            <TR key={l.lotId} className="cursor-pointer" onClick={() => openLot(l.lotId)}>
                              <TD>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    openLot(l.lotId);
                                  }}
                                  className="rounded-sm text-left font-medium tabular-nums text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                >
                                  {l.lotNo}
                                </button>
                              </TD>
                              <TD className="tabular-nums">{l.manufacturedOn ?? ""}</TD>
                              <TD className="tabular-nums">{expiryText(l)}</TD>
                              <TD><Badge tone={LOT_STATE_TONES[l.state]}>{LOT_STATE_LABELS[l.state]}</Badge></TD>
                              <TD numeric>{formatQty(l.qty)} {r.unit}</TD>
                              <TD>{l.warehouses.map((w) => `${w.warehouseName} ${formatQty(w.qty)}`).join(", ")}</TD>
                              {showCost ? <TD numeric>{l.unitCost === null ? "" : formatAmount(l.unitCost)}</TD> : null}
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </td>
                  </tr>
                ) : null}
              </React.Fragment>
            );
          })}
        </TBody>
      </Table>

      <SidePanel
        open={selected !== null}
        onClose={close}
        title={selected ? `LOT ${selected.lot.lotNo}` : "LOT"}
        description={selected ? `${selected.item.code} · ${selected.item.name}` : undefined}
      >
        {selected ? (
          <LotPanel key={`${selected.lot.lotId}-${panel?.nonce}`} item={selected.item} lot={selected.lot} warehouses={warehouses} permissions={permissions} showCost={showCost} />
        ) : null}
      </SidePanel>
    </>
  );
}

type LotAction = (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;

function LotPanel({
  item,
  lot,
  warehouses,
  permissions,
  showCost,
}: {
  item: StockItemRow;
  lot: StockLotRow;
  warehouses: WarehouseOption[];
  permissions: Permissions;
  showCost: boolean;
}) {
  // 저장에 성공하면 그 폼만 비운다(패널은 열어 둔 채 바뀐 수량을 보여 준다).
  const [nonces, setNonces] = React.useState({ status: 0, adjust: 0, transfer: 0, scrap: 0 });
  const bump = (key: keyof typeof nonces) => () => setNonces((n) => ({ ...n, [key]: n[key] + 1 }));
  const statusTargets = LOT_STATUS_TARGETS.filter((s) => s !== lot.status);
  const otherWarehouses = (fromId: number) => warehouses.filter((w) => w.id !== fromId);
  const [fromId, setFromId] = React.useState(lot.warehouses[0]?.warehouseId ?? 0);
  const noActions = !permissions.canAdjust && !permissions.canTransfer;

  const warehouseSelect = (id: string, name: string, onChange?: (value: number) => void) => (
    <Select id={id} name={name} defaultValue={lot.warehouses[0]?.warehouseId} onChange={onChange ? (e) => onChange(Number(e.target.value)) : undefined}>
      {lot.warehouses.map((w) => (
        <option key={w.warehouseId} value={w.warehouseId}>{w.warehouseName} (현재 {formatQty(w.qty)} {item.unit})</option>
      ))}
    </Select>
  );
  const hiddenLot = <input type="hidden" name="lotId" value={lot.lotId} />;
  const form = (key: keyof typeof nonces, action: LotAction, children: (errors: Record<string, string[]> | undefined) => React.ReactNode) => (
    <ActionForm key={nonces[key]} action={action} onSuccess={bump(key)} className="flex flex-col gap-3">
      {children}
    </ActionForm>
  );

  return (
    <>
      <dl className="grid grid-cols-[6.5rem_1fr] gap-y-2 text-sm" data-testid="lot-summary">
        <dt className="text-muted">수량</dt>
        <dd className="font-medium tabular-nums text-ink" data-testid="lot-qty">{formatQty(lot.qty)} {item.unit}</dd>
        <dt className="text-muted">상태</dt>
        <dd><Badge tone={LOT_STATE_TONES[lot.state]} data-testid="lot-state">{LOT_STATE_LABELS[lot.state]}</Badge></dd>
        <dt className="text-muted">제조일자</dt>
        <dd className="text-ink">{lot.manufacturedOn ?? "모름"}</dd>
        <dt className="text-muted">소비기한</dt>
        <dd className="text-ink">{lot.expiresOn ? expiryText(lot) : "없음"}</dd>
        <dt className="text-muted">라벨 번호</dt>
        <dd className="tabular-nums text-ink">{lot.labelBarcode ?? ""}</dd>
        {showCost ? (
          <>
            <dt className="text-muted">단가</dt>
            <dd className="tabular-nums text-ink">{lot.unitCost === null ? "미정" : `${formatAmount(lot.unitCost)}원`}</dd>
          </>
        ) : null}
        <dt className="text-muted">창고별</dt>
        <dd>
          <ul className="flex flex-col gap-0.5">
            {lot.warehouses.map((w) => (
              <li key={w.warehouseId} className="tabular-nums text-ink">{w.warehouseName} {formatQty(w.qty)} {item.unit}</li>
            ))}
          </ul>
        </dd>
      </dl>

      {noActions ? <p className="mt-6 border-t border-line pt-4 text-sm text-muted">조회만 할 수 있습니다. 조정·이동·폐기는 물류·생산·관리 부서에서 합니다.</p> : null}

      {permissions.canAdjust ? (
        <PanelSection title="상태 변경" description="보류하면 가용재고에서 빠집니다. 사유와 함께 기록이 남습니다.">
          {form("status", changeLotStatusAction, (errors) => (
            <>
              {hiddenLot}
              <Field label="바꿀 상태" htmlFor="lot-status" required error={errors?.status}>
                <Select id="lot-status" name="status" defaultValue={statusTargets[0]}>
                  {statusTargets.map((s) => (
                    <option key={s} value={s}>{LOT_STATUS_LABELS[s]}</option>
                  ))}
                </Select>
              </Field>
              <Field label="상태 변경 사유" htmlFor="lot-status-reason" required error={errors?.reason}>
                <Input id="lot-status-reason" name="reason" maxLength={200} />
              </Field>
              <ActionSubmit variant="secondary" className="self-start" pendingText="처리 중…">상태 변경</ActionSubmit>
            </>
          ))}
        </PanelSection>
      ) : null}

      {permissions.canAdjust ? (
        <PanelSection title="재고 조정" description="실사 수량을 넣으면 현재고와의 차이만큼 조정 기록이 생깁니다.">
          {form("adjust", adjustStockAction, (errors) => (
            <>
              {hiddenLot}
              <Field label="조정할 창고" htmlFor="adjust-warehouse" required error={errors?.warehouseId}>
                {warehouseSelect("adjust-warehouse", "warehouseId")}
              </Field>
              <Field label="조정 방식" htmlFor="adjust-mode" required error={errors?.mode}>
                <Select id="adjust-mode" name="mode" defaultValue="counted">
                  <option value="counted">실사 수량(세어 본 수량)</option>
                  <option value="delta">증감(늘리면 +, 줄이면 −)</option>
                </Select>
              </Field>
              <Field label="조정 수량" htmlFor="adjust-qty" required error={errors?.qty}>
                <Input id="adjust-qty" name="qty" inputMode="decimal" autoComplete="off" />
              </Field>
              <Field label="조정 사유" htmlFor="adjust-reason" required error={errors?.reason}>
                <Input id="adjust-reason" name="reason" maxLength={200} />
              </Field>
              <ActionSubmit variant="secondary" className="self-start" pendingText="처리 중…">조정 등록</ActionSubmit>
            </>
          ))}
        </PanelSection>
      ) : null}

      {permissions.canTransfer && warehouses.length > 1 ? (
        <PanelSection title="창고 이동">
          {form("transfer", transferStockAction, (errors) => (
            <>
              {hiddenLot}
              <Field label="보내는 창고" htmlFor="transfer-from" required error={errors?.fromWarehouseId}>
                {warehouseSelect("transfer-from", "fromWarehouseId", setFromId)}
              </Field>
              <Field label="받는 창고" htmlFor="transfer-to" required error={errors?.toWarehouseId}>
                <Select id="transfer-to" name="toWarehouseId" key={fromId}>
                  {otherWarehouses(fromId).map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="이동 수량" htmlFor="transfer-qty" required error={errors?.qty}>
                <Input id="transfer-qty" name="qty" inputMode="decimal" autoComplete="off" />
              </Field>
              <Field label="이동 사유" htmlFor="transfer-reason" required error={errors?.reason}>
                <Input id="transfer-reason" name="reason" maxLength={200} />
              </Field>
              <ActionSubmit variant="secondary" className="self-start" pendingText="처리 중…">이동 등록</ActionSubmit>
            </>
          ))}
        </PanelSection>
      ) : null}

      {permissions.canAdjust ? (
        <PanelSection title="폐기" description="폐기한 수량은 되돌릴 수 없습니다. 잘못 넣었으면 조정으로 바로잡습니다.">
          {form("scrap", scrapStockAction, (errors) => (
            <>
              {hiddenLot}
              <Field label="폐기할 창고" htmlFor="scrap-warehouse" required error={errors?.warehouseId}>
                {warehouseSelect("scrap-warehouse", "warehouseId")}
              </Field>
              <Field label="폐기 수량" htmlFor="scrap-qty" required error={errors?.qty}>
                <Input id="scrap-qty" name="qty" inputMode="decimal" autoComplete="off" />
              </Field>
              <Field label="폐기 사유" htmlFor="scrap-reason" required error={errors?.reason}>
                <Input id="scrap-reason" name="reason" maxLength={200} />
              </Field>
              <ActionSubmit variant="danger" className="self-start" pendingText="처리 중…">폐기 등록</ActionSubmit>
            </>
          ))}
        </PanelSection>
      ) : null}
    </>
  );
}
