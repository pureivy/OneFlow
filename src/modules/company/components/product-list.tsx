"use client";

import * as React from "react";
import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { fileUrl, IMAGE_MIMES } from "@/lib/file-types";
import { RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { removeItemPhotoAction, uploadItemPhotoAction } from "../actions";
import type { BrochureItemRow } from "../queries";
import { FileUpload, ListToolbar } from "./company-parts";

const MASTER_ITEMS = "/master?tab=items";

/**
 * 회사소개서에 나가는 제품. 어떤 품목을 내보낼지와 소개 문구는 기준정보의 품목에서 정하고,
 * 여기서는 그 결과를 보고 사진(품목당 1장)만 올린다.
 */
export function ProductList({ rows, canEdit, canEditMaster }: { rows: BrochureItemRow[]; canEdit: boolean; canEditMaster: boolean }) {
  const { panel, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;

  return (
    <>
      <ListToolbar count={rows.length}>
        소개서에 내보낼 품목과 소개 문구는{" "}
        <Link href={MASTER_ITEMS} className="font-medium text-primary hover:underline">
          기준정보 &gt; 품목
        </Link>
        의 &quot;회사소개서에 노출&quot;에서 {canEditMaster ? "정합니다" : "정합니다(대표·관리 부서장)"}. 여기서는 사진을 올립니다.
      </ListToolbar>
      {rows.length === 0 ? (
        <EmptyState
          title="소개서에 노출하는 제품이 없습니다"
          description="기준정보의 품목에서 &quot;회사소개서에 노출&quot;을 체크하면 여기에 나옵니다."
          action={
            <Link href={MASTER_ITEMS} className="text-sm font-medium text-primary hover:underline">
              기준정보 &gt; 품목으로 가기
            </Link>
          }
        />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>사진</TH><TH>코드</TH><TH>품목명</TH><TH>규격</TH><TH>소개 문구</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD>
                  {r.photo ? (
                    // eslint-disable-next-line @next/next/no-img-element -- 로그인 쿠키로 보호된 첨부라 next/image 최적화 경로를 쓰지 않는다
                    <img src={fileUrl(r.photo.storageKey)} alt={`${r.name} 사진`} className="h-10 w-14 max-w-none rounded border border-line object-cover" />
                  ) : (
                    <span className="text-faint">없음</span>
                  )}
                </TD>
                <TD className="tabular-nums">{r.code}</TD>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                <TD>{r.spec ?? ""}</TD>
                <TD className="min-w-48 whitespace-normal">{r.brochureText ?? ""}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={selected !== null} onClose={close} title="제품 사진" description={selected ? `${selected.code} · ${selected.name}` : undefined}>
        {selected ? (
          <div key={panel?.nonce} className="flex flex-col gap-4">
            <div>
              <h3 className="text-sm font-medium text-ink">소개 문구</h3>
              <p className="mt-1 text-sm whitespace-pre-wrap text-muted">{selected.brochureText ?? "적은 문구가 없습니다."}</p>
            </div>
            <FileUpload
              label="제품 사진"
              accept={IMAGE_MIMES}
              current={selected.photo}
              ownerId={selected.id}
              uploadAction={uploadItemPhotoAction}
              removeAction={removeItemPhotoAction}
              canEdit={canEdit}
            />
          </div>
        ) : null}
      </SidePanel>
    </>
  );
}
