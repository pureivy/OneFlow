"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { fileUrl, IMAGE_MIMES } from "@/lib/file-types";
import { RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { removeItemPhotoAction, uploadItemPhotoAction } from "../actions";
import { brochureGroupLayout, groupByBrochureCategory } from "../brochure-groups";
import type { BrochureItemRow } from "../queries";
import { FileUpload, ListToolbar } from "./company-parts";

const MASTER_ITEMS = "/master?tab=items";

/**
 * 회사소개서에 나가는 제품. 어떤 품목을 내보낼지와 소개 문구는 기준정보의 품목에서 정하고,
 * 여기서는 그 결과를 보고 사진(품목당 1장)만 올린다.
 *
 * 목록은 회사소개서 PDF 와 같은 분류 묶음·같은 순서로 그린다. 묶는 규칙과 1단/2단 판정을 여기서 다시 쓰지 않고
 * brochure-groups.ts 의 순수 함수(groupByBrochureCategory·brochureGroupLayout)를 그대로 부른다(getBrochureData 와 같은 입력).
 * 분류가 하나도 없으면 묶음이 1개(category null)라 소제목 없이 한 목록이다.
 *
 * 표는 묶음마다 따로지만 열 폭은 묶음끼리 같다: table-fixed + 공통 <colgroup>(PRODUCT_COLUMNS).
 * 내용에 맞춰 폭을 정하게 두면 사진 유무·이름 길이에 따라 코드·품목명 열이 묶음마다 다른 자리에서 시작한다.
 * 폭이 고정이라 긴 글(코드·품목명·규격)은 칸 안에서 줄을 바꾸고, 좁은 화면에서는 표의 최소 폭 때문에 표 안에서 가로 스크롤한다.
 */
const PRODUCT_COLUMNS = ["w-20", "w-32", "", "w-36", "w-[36%]"] as const;
export function ProductList({ rows, canEdit, canEditMaster }: { rows: BrochureItemRow[]; canEdit: boolean; canEditMaster: boolean }) {
  const { panel, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const groups = groupByBrochureCategory(rows).map((group) => ({
    ...group,
    layout: brochureGroupLayout(group.items.map((r) => ({ text: r.brochureText, photo: r.photo }))),
  }));

  return (
    <>
      <ListToolbar count={rows.length}>
        소개서에 내보낼 품목과 소개 문구는{" "}
        <Link href={MASTER_ITEMS} className="font-medium text-primary hover:underline">
          기준정보 &gt; 품목
        </Link>
        의 &quot;회사소개서에 노출&quot;에서 {canEditMaster ? "정합니다" : "정합니다(대표·관리 부서장)"}. 여기서는 사진을 올립니다.
        <span className="mt-1 block" data-testid="product-group-hint">
          제품은 품목의 분류별로 묶어 보여 줍니다. 분류는 기준정보 &gt; 품목에서 고칩니다. 소개서도 이 묶음 순서로 찍힙니다. 사진·소개
          문구가 하나도 없는 분류(2건 이상)는 소개서에 이름·규격만 한 줄에 두 건씩(2단) 찍힙니다.
        </span>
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
        <div className="flex flex-col gap-6">
          {groups.map((group) => (
            <section key={group.category ?? ""} data-testid="product-group" aria-label={group.category ?? "제품"}>
              {group.category !== null ? (
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h3 className="min-w-0 text-sm font-semibold break-words text-ink" data-testid="product-group-title">{group.category}</h3>
                  <span className="text-sm text-muted" data-testid="product-group-count">{group.items.length}건</span>
                  {group.layout === "compact" ? (
                    <Badge title="이 묶음의 모든 제품에 사진·소개 문구가 없어 소개서에는 이름·규격만 한 줄에 두 건씩(2단) 찍힙니다" data-testid="product-group-layout">
                      소개서: 2단 목록
                    </Badge>
                  ) : null}
                </div>
              ) : null}
              <Table className="min-w-[44rem] table-fixed">
                <colgroup>
                  {PRODUCT_COLUMNS.map((width, index) => (
                    <col key={index} className={width || undefined} />
                  ))}
                </colgroup>
                <THead>
                  <tr>
                    <TH>사진</TH><TH>코드</TH><TH>품목명</TH><TH>규격</TH><TH>소개 문구</TH>
                  </tr>
                </THead>
                <TBody>
                  {group.items.map((r) => (
                    <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                      <TD>
                        {r.photo ? (
                          // eslint-disable-next-line @next/next/no-img-element -- 로그인 쿠키로 보호된 첨부라 next/image 최적화 경로를 쓰지 않는다
                          <img src={fileUrl(r.photo.storageKey)} alt={`${r.name} 사진`} className="h-10 w-14 max-w-none rounded border border-line object-cover" />
                        ) : (
                          <span className="text-faint">없음</span>
                        )}
                      </TD>
                      <TD className="break-all whitespace-normal tabular-nums">{r.code}</TD>
                      <TD className="break-words whitespace-normal"><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                      <TD className="break-words whitespace-normal">{r.spec ?? ""}</TD>
                      <TD className="break-words whitespace-normal">{r.brochureText ?? ""}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </section>
          ))}
        </div>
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
