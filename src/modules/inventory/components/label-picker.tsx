"use client";

import * as React from "react";
import Form from "next/form";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { MAX_LABEL_COPIES } from "../labels";

export type LabelPickRow = { lotId: number; lotNo: string; itemName: string; originLabel: string; manufacturedOn: string | null; expiresOn: string | null; createdOn: string };

/**
 * 라벨을 찍을 LOT 고르기. 고른 LOT 은 주소(?ids=…&copies=…)로 넘겨 같은 화면이 인쇄 미리보기를 그린다.
 * 인쇄 여부는 저장하지 않는다(필요한 LOT 을 다시 골라 찍는다).
 */
export function LabelPicker({ rows, origin }: { rows: LabelPickRow[]; origin: string }) {
  const [picked, setPicked] = React.useState<Set<number>>(new Set());
  const toggle = (lotId: number) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(lotId)) next.add(lotId);
      return next;
    });
  const allPicked = rows.length > 0 && picked.size === rows.length;

  return (
    <Form action="/labels" className="flex min-w-0 flex-col gap-3">
      <input type="hidden" name="origin" value={origin} />
      <Table data-testid="label-lots">
        <THead>
          <tr>
            <TH className="w-10">
              <input
                type="checkbox"
                aria-label="전체 선택"
                className="size-4"
                checked={allPicked}
                onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.lotId)))}
              />
            </TH>
            <TH>품목</TH><TH>LOT 번호</TH><TH>구분</TH><TH>제조일자</TH><TH>소비기한</TH><TH>만든 날</TH>
          </tr>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.lotId}>
              <TD>
                <input type="checkbox" name="ids" value={r.lotId} aria-label={`${r.lotNo} 선택`} className="size-4" checked={picked.has(r.lotId)} onChange={() => toggle(r.lotId)} />
              </TD>
              <TD>{r.itemName}</TD>
              <TD className="tabular-nums">{r.lotNo}</TD>
              <TD>{r.originLabel}</TD>
              <TD className="tabular-nums">{r.manufacturedOn ?? ""}</TD>
              <TD className="tabular-nums">{r.expiresOn ?? ""}</TD>
              <TD className="tabular-nums">{r.createdOn}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="label-copies" className="text-sm text-muted">LOT 마다</label>
        <Select id="label-copies" name="copies" defaultValue="1" className="w-auto">
          {Array.from({ length: MAX_LABEL_COPIES }, (_, i) => (
            <option key={i + 1} value={i + 1}>{i + 1}장</option>
          ))}
        </Select>
        <Button type="submit" disabled={picked.size === 0}>고른 {picked.size}건 라벨 만들기</Button>
      </div>
    </Form>
  );
}

/** 브라우저 인쇄 창을 연다. */
export function PrintButton({ children }: { children: React.ReactNode }) {
  return <Button onClick={() => window.print()}>{children}</Button>;
}
