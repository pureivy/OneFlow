"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TBody, TD, TH, THead } from "@/components/ui/table";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { registerOpeningStockAction } from "../actions";
import { OPENING_PASTE_COLUMNS, parseOpeningPaste } from "../opening-paste";
import type { ItemOption, WarehouseOption } from "../queries";
import { isExpiredOn, suggestExpiresOn } from "../scan";

type Line = {
  key: number;
  itemId: string;
  warehouseId: string;
  qty: string;
  manufacturedOn: string;
  expiresOn: string;
  /** 소비기한을 사람이 직접 고쳤는가(고쳤으면 자동 제안으로 덮어쓰지 않는다) */
  expiresTouched: boolean;
  unitCost: string;
};

const blank = (key: number): Line => ({ key, itemId: "", warehouseId: "", qty: "", manufacturedOn: "", expiresOn: "", expiresTouched: false, unitCost: "" });
const isEmpty = (l: Line) => l.itemId === "" && l.qty.trim() === "" && l.manufacturedOn === "" && l.unitCost.trim() === "";

/**
 * 기초재고 등록: 시스템을 처음 쓸 때 현재 창고에 있는 재고를 LOT 단위로 넣는다.
 * 여러 줄을 한 번에 넣고, 엑셀에서 복사한 칸을 붙여 넣어 줄을 채울 수 있다.
 * 소비기한은 제조일자를 넣으면 품목의 소비기한 기준일수로 자동 제안된다(고칠 수 있다).
 *
 * 소비기한이 이미 지난 줄(제조일 + 기준일수가 오늘보다 앞선 경우 포함)은 등록은 되지만 가용재고에 들어가지 않는다.
 * 저장하기 전에 그 줄과 등록 버튼 위에 경고를 보여 준다(`today` 는 서버가 넘긴 업무 날짜).
 */
export function OpeningForm({ items, warehouses, showCost, today }: { items: ItemOption[]; warehouses: WarehouseOption[]; showCost: boolean; today: string }) {
  const router = useRouter();
  const nextKey = React.useRef(2);
  const [lines, setLines] = React.useState<Line[]>([blank(1)]);
  const [paste, setPaste] = React.useState("");
  const [pasteErrors, setPasteErrors] = React.useState<string[]>([]);
  const itemById = React.useMemo(() => new Map(items.map((i) => [String(i.id), i])), [items]);

  const suggest = (line: Line): Line => {
    if (line.expiresTouched) return line;
    const shelfLifeDays = itemById.get(line.itemId)?.shelfLifeDays ?? null;
    return { ...line, expiresOn: suggestExpiresOn(line.manufacturedOn || null, shelfLifeDays) ?? "" };
  };
  const update = (key: number, patch: Partial<Line>, resuggest = false) =>
    setLines((current) => current.map((l) => (l.key === key ? (resuggest ? suggest({ ...l, ...patch }) : { ...l, ...patch }) : l)));
  const addLine = () => setLines((current) => [...current, blank(nextKey.current++)]);
  const removeLine = (key: number) => setLines((current) => (current.length === 1 ? [blank(nextKey.current++)] : current.filter((l) => l.key !== key)));

  const applyPaste = () => {
    const result = parseOpeningPaste(paste, items, warehouses);
    setPasteErrors(result.errors);
    if (result.lines.length === 0) return;
    const pasted = result.lines.map((p) =>
      suggest({
        key: nextKey.current++,
        itemId: String(p.itemId),
        warehouseId: String(p.warehouseId),
        qty: p.qty,
        manufacturedOn: p.manufacturedOn,
        expiresOn: p.expiresOn,
        expiresTouched: p.expiresOn !== "",
        unitCost: showCost ? p.unitCost : "",
      }),
    );
    setLines((current) => [...current.filter((l) => !isEmpty(l)), ...pasted]);
    if (result.errors.length === 0) setPaste("");
  };

  const filled = lines.filter((l) => !isEmpty(l));
  const expiredCount = filled.filter((l) => isExpiredOn(l.expiresOn, today)).length;
  const payload = JSON.stringify(
    filled.map((l) => ({ itemId: l.itemId, warehouseId: l.warehouseId, qty: l.qty, manufacturedOn: l.manufacturedOn, expiresOn: l.expiresOn, unitCost: l.unitCost })),
  );

  if (items.length === 0 || warehouses.length === 0) {
    return <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-muted">기초재고를 넣으려면 기준정보에 사용 중인 품목과 창고가 먼저 있어야 합니다.</p>;
  }

  return (
    <div className="min-w-0 space-y-6">
      <section className="rounded-lg border border-line bg-surface p-4">
        <Label htmlFor="opening-paste">엑셀에서 붙여넣기</Label>
        <p className="mt-1 text-sm text-muted">
          엑셀에서 칸을 복사해 아래에 붙여 넣습니다. 열 순서: {(showCost ? OPENING_PASTE_COLUMNS : OPENING_PASTE_COLUMNS.slice(0, 5)).join(" · ")} (제조일자부터는 비워도 됩니다). 품목과 창고는 코드나 이름으로 적습니다.
        </p>
        <Textarea
          id="opening-paste"
          className="mt-2 font-mono"
          rows={3}
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
          placeholder={"FG-001\tWH-F\t80\t2026-11-10"}
        />
        {pasteErrors.length > 0 ? (
          <ul className="mt-2 flex flex-col gap-1 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="paste-errors">
            {pasteErrors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        ) : null}
        <Button variant="secondary" className="mt-3" onClick={applyPaste} disabled={paste.trim() === ""}>붙여넣은 내용 넣기</Button>
      </section>

      <ActionForm
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
        action={registerOpeningStockAction}
        onSuccess={() => {
          setLines([blank(nextKey.current++)]);
          router.push("/inventory?tab=stock");
        }}
      >
        {() => (
          <>
            <input type="hidden" name="lines" value={payload} />
            <Table data-testid="opening-lines">
              <THead>
                <tr>
                  <TH>품목</TH><TH>창고</TH><TH numeric>수량</TH><TH>제조일자</TH><TH>소비기한</TH>{showCost ? <TH numeric>단가(원)</TH> : null}<TH aria-label="줄 삭제" />
                </tr>
              </THead>
              <TBody>
                {lines.map((l, index) => {
                  const n = index + 1;
                  const unit = itemById.get(l.itemId)?.unit;
                  return (
                    <tr key={l.key}>
                      <TD>
                        <Select aria-label={`${n}번째 줄 품목`} value={l.itemId} onChange={(e) => update(l.key, { itemId: e.target.value }, true)} className="min-w-48">
                          <option value="">품목 선택</option>
                          {items.map((i) => (
                            <option key={i.id} value={i.id}>{i.code} · {i.name}</option>
                          ))}
                        </Select>
                      </TD>
                      <TD>
                        <Select aria-label={`${n}번째 줄 창고`} value={l.warehouseId} onChange={(e) => update(l.key, { warehouseId: e.target.value })} className="min-w-36">
                          <option value="">창고 선택</option>
                          {warehouses.map((w) => (
                            <option key={w.id} value={w.id}>{w.name}</option>
                          ))}
                        </Select>
                      </TD>
                      <TD>
                        <div className="flex items-center justify-end gap-1.5">
                          <Input aria-label={`${n}번째 줄 수량`} value={l.qty} onChange={(e) => update(l.key, { qty: e.target.value })} inputMode="decimal" autoComplete="off" className="w-28 text-right" />
                          <span className="w-8 text-sm text-muted">{unit ?? ""}</span>
                        </div>
                      </TD>
                      <TD>
                        <Input type="date" aria-label={`${n}번째 줄 제조일자`} value={l.manufacturedOn} onChange={(e) => update(l.key, { manufacturedOn: e.target.value }, true)} className="w-40" />
                      </TD>
                      <TD>
                        <Input type="date" aria-label={`${n}번째 줄 소비기한`} value={l.expiresOn} onChange={(e) => update(l.key, { expiresOn: e.target.value, expiresTouched: e.target.value !== "" })} className="w-40" />
                        {isExpiredOn(l.expiresOn, today) ? (
                          <p className="mt-1 text-xs font-medium text-danger" data-testid="opening-line-expired">이미 지난 소비기한</p>
                        ) : null}
                      </TD>
                      {showCost ? (
                        <TD>
                          <Input aria-label={`${n}번째 줄 단가`} value={l.unitCost} onChange={(e) => update(l.key, { unitCost: e.target.value })} inputMode="decimal" autoComplete="off" className="w-28 text-right" />
                        </TD>
                      ) : null}
                      <TD>
                        <button type="button" onClick={() => removeLine(l.key)} aria-label={`${n}번째 줄 삭제`} className="rounded-md p-2 text-muted hover:bg-subtle hover:text-danger">
                          <Trash2 className="size-4" aria-hidden="true" />
                        </button>
                      </TD>
                    </tr>
                  );
                })}
              </TBody>
            </Table>
            <p className="text-sm text-muted">
              줄마다 LOT 이 하나씩 만들어집니다. LOT 번호와 라벨 번호는 자동으로 붙고, 소비기한을 비우면 제조일자와 품목의 소비기한 기준일수로 계산합니다.
            </p>
            {expiredCount > 0 ? (
              <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" role="status" data-testid="opening-expired-warning">
                소비기한이 이미 지난 줄이 {expiredCount}건 있습니다(오늘 {today} 기준). 그대로 등록하면 재고에는 잡히지만 가용재고에는 들어가지 않습니다. 제조일자와 소비기한을 다시 확인해 주세요.
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={addLine}>줄 추가</Button>
              <ActionSubmit disabled={filled.length === 0} pendingText="등록 중…">기초재고 {filled.length}건 등록</ActionSubmit>
            </div>
          </>
        )}
      </ActionForm>
    </div>
  );
}
