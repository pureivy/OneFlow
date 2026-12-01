import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { seoulDate } from "@/lib/clock";
import { barcodeSvg } from "@/lib/labels";
import { LabelPicker, PrintButton } from "@/modules/inventory/components/label-picker";
import { MAX_LABEL_COPIES } from "@/modules/inventory/labels";
import { getLabelLots, LABEL_ORIGINS, listRecentLots, type LabelLot, type LabelOrigin } from "@/modules/inventory/ops-queries";
import { pickParam } from "@/modules/master/filters";

export const metadata: Metadata = { title: "라벨" };

const ORIGIN_LABELS: Record<LabelOrigin, string> = { all: "전체", purchase: "구매 입고", production: "생산", opening: "기초재고", return: "반품" };
/** A4 라벨지 3 × 8 (한 칸 70mm × 37mm) */
const LABELS_PER_PAGE = 24;
const MAX_LABELS = 240;

/** 인쇄할 때는 라벨 용지만 남긴다(메뉴·버튼은 찍히지 않는다). 화면에서는 같은 크기로 미리 보여 준다. */
const SHEET_CSS = `
.label-page { display: grid; grid-template-columns: repeat(3, 70mm); grid-auto-rows: 37mm; width: 210mm; height: 296mm; background: #fff; color: #000; }
.label-cell { box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; padding: 2.5mm 3mm; outline: 1px dashed #c8c8c8; outline-offset: -1px; font-size: 8pt; line-height: 1.25; }
.label-name { font-size: 10pt; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.label-code svg { display: block; width: 100%; height: 15mm; }
@media screen { .label-page + .label-page { margin-top: 16px; } }
@media print {
  @page { size: A4 portrait; margin: 0; }
  html, body { background: #fff !important; }
  body * { visibility: hidden !important; }
  .label-sheet, .label-sheet * { visibility: visible !important; }
  .label-sheet { position: absolute; left: 0; top: 0; margin: 0 !important; padding: 0 !important; border: 0 !important; overflow: visible !important; }
  .label-page { break-after: page; padding-top: 0.5mm; }
  .label-page:last-child { break-after: auto; }
  .label-cell { outline: none; break-inside: avoid; }
}
`;

function lotIds(value: string | string[] | undefined): number[] {
  const raw = (Array.isArray(value) ? value : value === undefined ? [] : [value]).flatMap((v) => v.split(","));
  return [...new Set(raw.filter((v) => /^\d{1,9}$/.test(v)).map(Number))].slice(0, MAX_LABELS);
}

function LabelCell({ lot }: { lot: LabelLot }) {
  return (
    <div className="label-cell" data-testid="label-cell">
      <div>
        <p className="label-name">{lot.itemName}</p>
        <p>LOT {lot.lotNo}</p>
        <p>
          제조 {lot.manufacturedOn ?? "-"} · 소비기한 {lot.expiresOn ?? "-"}
        </p>
      </div>
      <div className="label-code" role="img" aria-label={`바코드 ${lot.labelBarcode}`} dangerouslySetInnerHTML={{ __html: barcodeSvg(lot.labelBarcode, { heightMm: 9 }) }} />
    </div>
  );
}

/**
 * LOT 라벨 일괄 인쇄. 최근에 만든 LOT 에서 골라 A4 라벨지(3 × 8)에 찍는다.
 * 인쇄 대기·인쇄 여부는 저장하지 않는다. 라벨 값은 숫자 10자리(Code 128)다.
 */
export default async function LabelsPage({ searchParams }: PageProps<"/labels">) {
  const user = await requireOfficeUser();
  if (!can(user, "label.print")) return <Forbidden />;

  const params = await searchParams;
  const origin = pickParam(params.origin, LABEL_ORIGINS, "all");
  const ids = lotIds(params.ids);

  if (ids.length > 0) {
    const copies = Number(pickParam(params.copies, Array.from({ length: MAX_LABEL_COPIES }, (_, i) => String(i + 1)), "1"));
    const lots = await getLabelLots(ids);
    const cells = lots.flatMap((lot) => Array.from({ length: copies }, (_, copy) => ({ lot, key: `${lot.lotId}-${copy}` }))).slice(0, MAX_LABELS);
    const pages = Array.from({ length: Math.ceil(cells.length / LABELS_PER_PAGE) }, (_, i) => cells.slice(i * LABELS_PER_PAGE, (i + 1) * LABELS_PER_PAGE));
    const back = <Link href={`/labels?origin=${origin}`} className={buttonClass("secondary")}>다시 고르기</Link>;
    return (
      <>
        <PageHeader title="라벨" description={`LOT ${lots.length}건 · 라벨 ${cells.length}장 · A4 ${pages.length}쪽`} actions={<>{back}{cells.length > 0 ? <PrintButton>인쇄</PrintButton> : null}</>} />
        {cells.length === 0 ? (
          <EmptyState title="찍을 라벨이 없습니다" description="고른 LOT 을 찾을 수 없습니다. 다시 골라 주세요." action={back} />
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">
              A4 라벨지 3 × 8칸(한 칸 70 × 37mm)에 맞춰 찍습니다. 인쇄 창에서 용지 A4, 배율 100%(실제 크기), 여백 없음으로 맞춰 주세요.
            </p>
            <style>{SHEET_CSS}</style>
            <div className="label-sheet max-w-full overflow-x-auto rounded-lg border border-line bg-subtle p-3" data-testid="label-sheet" data-labels={cells.length}>
              {pages.map((cellsOnPage, index) => (
                <div key={index} className="label-page" data-testid="label-page">
                  {cellsOnPage.map((cell) => (
                    <LabelCell key={cell.key} lot={cell.lot} />
                  ))}
                </div>
              ))}
            </div>
          </>
        )}
      </>
    );
  }

  const lots = await listRecentLots({ origin, limit: 100 });
  return (
    <>
      <PageHeader title="라벨" description="최근에 만든 LOT 에서 골라 라벨을 찍습니다. 인쇄 여부는 따로 저장하지 않습니다." />
      <LinkTabs tabs={LABEL_ORIGINS.map((key) => ({ key, label: ORIGIN_LABELS[key] }))} current={origin} basePath="/labels" param="origin" />
      {lots.length === 0 ? (
        <EmptyState title="라벨을 찍을 LOT 이 없습니다" description={origin === "all" ? "입고하거나 생산하면 LOT 이 만들어집니다." : `${ORIGIN_LABELS[origin]}(으)로 만든 LOT 이 아직 없습니다.`} />
      ) : (
        <>
          <LabelPicker
            key={origin}
            origin={origin}
            rows={lots.map((l) => ({ lotId: l.lotId, lotNo: l.lotNo, itemName: l.itemName, originLabel: ORIGIN_LABELS[l.origin], manufacturedOn: l.manufacturedOn, expiresOn: l.expiresOn, createdOn: seoulDate(l.createdAt) }))}
          />
          {lots.length === 100 ? <p className="mt-2 text-sm text-muted">최근 100건만 보여 줍니다.</p> : null}
        </>
      )}
    </>
  );
}
