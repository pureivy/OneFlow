import { Button, buttonClass } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatWon } from "@/lib/decimal";
import { ECOUNT_KINDS, ECOUNT_KIND_LABELS, sourceCheckText, type EcountKind } from "../ecount-format";
import { buildEcountExport, ecountDownloadHref, getEcountCommon, getEcountOptions } from "../ecount-queries";
import type { DateRange } from "../period";
import { EcountCommonForm, EcountFormatForm, EcountPasteBox } from "./ecount-forms";

/**
 * 보고 > "이카운트 올리기" 탭(서버 컴포넌트). 부르는 쪽(/reports 페이지)이 `canUseEcount(user)` 를 확인한 뒤 그린다.
 * 순서는 사용 순서와 같다: 사용 안내 → ① 서식 맞추기 → ② 공통 설정 → ③ 자료 만들기(기간·종류) → 복사.
 * 기간·종류는 주소(`kind`·`from`·`to`)로 갖고, 열 때마다 현재 DB 로 만든다(저장본 없음. 올렸는지도 기록하지 않는다).
 */
const PREVIEW_ROWS = 5;
const MAX_WARNINGS = 20;

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface p-4">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
      <div className="mt-3 min-w-0">{children}</div>
    </section>
  );
}

export async function EcountView({ kind, range, canEdit }: { kind: EcountKind; range: DateRange; canEdit: boolean }) {
  const [data, common, options] = await Promise.all([buildEcountExport(kind, range), getEcountCommon(), getEcountOptions()]);
  const label = ECOUNT_KIND_LABELS[kind];
  const entry = `${label}입력`;
  const source = kind === "sales" ? "매출(공급가, 반품 제외)" : "매입(공급가)";

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="ecount-panel">
      <Section title="사용 안내" description="이카운트의 [웹자료올리기]는 파일을 올리는 곳이 아니라, 엑셀 서식의 2행부터(머리글 제외) 복사한 셀을 붙여넣는 곳입니다.">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-ink" data-testid="ecount-guide">
          <li>이카운트 {entry} 화면 하단의 [웹자료올리기]를 누르고 [엑셀서식내려받기]로 귀사의 서식을 받습니다.</li>
          <li>받은 서식의 머리글 줄(1행)을 복사해 아래 &ldquo;① 서식 맞추기&rdquo;에 붙여넣고, 열마다 넣을 값을 확인한 뒤 저장합니다(처음 한 번).</li>
          <li>&ldquo;② 공통 설정&rdquo;에 이카운트의 창고코드와 {label} 거래유형 코드(과세·영세율 등)를 적습니다(처음 한 번). 비워 두면 그 칸이 빈 채로 나가 이카운트의 기본값이 들어갑니다.</li>
          <li>&ldquo;③ 자료 만들기&rdquo;에서 종류와 기간을 고르고 [자료 만들기]를 누릅니다.</li>
          <li>[전체 선택·복사]로 글을 복사해 이카운트의 웹자료올리기 창에 붙여넣고 저장합니다.</li>
        </ol>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-ink">
          <li>처음에는 1~2건만 올려 전표가 맞게 들어가는지 확인하세요.</li>
          <li className="text-danger">같은 기간을 두 번 올리면 이카운트에 중복 전표가 생깁니다(OneFlow 는 올렸는지 알지 못합니다).</li>
          <li>거래처코드·품목코드는 OneFlow 의 코드를 그대로 넣습니다. 이카운트에 같은 코드로 등록돼 있어야 합니다.</li>
        </ul>
      </Section>

      <Section title={`① 서식 맞추기 — ${label}`} description="머리글마다 OneFlow 의 어느 값을 넣을지 정합니다. 짝을 찾지 못한 머리글은 빈 칸으로 내보냅니다.">
        <div className="mb-3 flex flex-wrap gap-2">
          {ECOUNT_KINDS.map((k) => (
            <a key={k} href={`/reports?tab=ecount&kind=${k}&from=${range.from}&to=${range.to}`} className={buttonClass(k === kind ? "primary" : "secondary", "sm")} aria-current={k === kind ? "page" : undefined} data-testid={`ecount-kind-${k}`}>
              {ECOUNT_KIND_LABELS[k]} 서식
            </a>
          ))}
        </div>
        <EcountFormatForm key={`${kind}:${JSON.stringify(data.columns)}`} kind={kind} columns={data.columns} isDefault={data.isDefault} canEdit={canEdit} />
      </Section>

      <Section title="② 공통 설정" description="이카운트 쪽 코드입니다. 창고·통화 코드는 판매·구매가 함께 쓰고, 거래유형 코드는 판매와 구매를 따로 적습니다(이카운트의 선택지가 서로 다릅니다). 코드는 이카운트의 기초등록 화면에서 확인합니다.">
        <EcountCommonForm key={JSON.stringify(common)} common={common} warehouses={options.warehouses} currencies={options.currencies} canEdit={canEdit} />
      </Section>

      <Section title="③ 자료 만들기" description={kind === "sales" ? "매출 1건(출고 1건) = 전표 1개(같은 순번), 품목 줄 1개 = 1행. 일자는 매출 인식일(출고 확정일)입니다." : "같은 입고번호 = 전표 1개(같은 순번), 입고 1행 = 1행. 일자는 매입일(입고일)입니다."}>
        <form method="get" action="/reports" className="mb-3 flex flex-wrap items-end gap-2" data-testid="ecount-range">
          <input type="hidden" name="tab" value="ecount" />
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            종류
            <Select name="kind" defaultValue={kind} className="w-28">
              {ECOUNT_KINDS.map((k) => (
                <option key={k} value={k}>{ECOUNT_KIND_LABELS[k]}</option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            시작일
            <Input type="date" name="from" defaultValue={range.from} className="w-40" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            종료일
            <Input type="date" name="to" defaultValue={range.to} className="w-40" />
          </label>
          <Button type="submit" data-testid="ecount-make">자료 만들기</Button>
        </form>

        <div className="flex min-w-0 flex-col gap-3" data-testid="ecount-result">
          <p className="text-sm text-ink" data-testid="ecount-result-title">
            {label} · {range.from} ~ {range.to}
          </p>
          {data.excludedReturns > 0 ? (
            <p className="rounded-md border border-line bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="ecount-returns">
              반품 {data.excludedReturns}건은 포함하지 않았습니다 — 이카운트에서 반품으로 따로 입력하세요.
            </p>
          ) : null}
          {data.unpricedReceipts > 0 ? (
            <p className="rounded-md border border-line bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="ecount-unpriced">
              단가가 없어 매입이 만들어지지 않은 입고 {data.unpricedReceipts}건은 포함하지 않았습니다 — 구매·재무의 &ldquo;단가 미입력 입고&rdquo;에서 단가를 넣으면 들어갑니다.
            </p>
          ) : null}
          {!data.ok ? (
            <p className="rounded-md border border-line bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="ecount-error">{data.error}</p>
          ) : data.matrix.length === 0 ? (
            <p className="text-sm text-muted" data-testid="ecount-empty">이 기간에 올릴 {label} 자료가 없습니다.</p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="ecount-summary">
                {[
                  ["ecount-line-count", "줄 수", `${data.summary.lineCount}줄`],
                  ["ecount-voucher-count", "전표 수", `${data.summary.voucherCount}건`],
                  ["ecount-supply", "공급가액 합", `${formatWon(data.summary.supply)}원`],
                  ["ecount-vat", "부가세 합", `${formatWon(data.summary.vat)}원`],
                ].map(([id, name, value]) => (
                  <div key={id} className="min-w-0 rounded-lg border border-line bg-surface px-4 py-3">
                    <dt className="truncate text-xs text-muted">{name}</dt>
                    <dd className="mt-1 truncate text-lg font-semibold tabular-nums text-ink" data-testid={id}>{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-sm text-muted" data-testid="ecount-source-check">
                같은 기간 화면의 {source} 합은 {formatWon(data.sourceSupply)}원입니다. {sourceCheckText(data.sourceSupply, data.summary.supply)}
              </p>
              {data.notices.length > 0 ? (
                <ul className="list-disc rounded-md border border-line bg-warning-soft py-2 pl-8 pr-3 text-sm text-ink" data-testid="ecount-notices">
                  {data.notices.map((notice) => (
                    <li key={notice}>{notice}</li>
                  ))}
                </ul>
              ) : null}
              {data.warnings.length > 0 ? (
                <div className="rounded-md border border-line bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="ecount-warnings">
                  <p className="font-medium">확인이 필요한 줄 {data.warnings.length}건</p>
                  <ul className="mt-1 list-disc pl-5">
                    {data.warnings.slice(0, MAX_WARNINGS).map((w, i) => (
                      <li key={i}>{w.row}번째 줄: {w.message}</li>
                    ))}
                  </ul>
                  {data.warnings.length > MAX_WARNINGS ? <p className="mt-1">…외 {data.warnings.length - MAX_WARNINGS}건</p> : null}
                </div>
              ) : null}
              {data.isDefault ? (
                <p className="rounded-md border border-line bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="ecount-default-warning">
                  아래 글은 귀사 서식이 아니라 기본(추정) 열 구성 {data.columns.length}열로 만든 것입니다. 그대로 올리면 칸이 밀린 전표가 생길 수 있습니다. &ldquo;① 서식 맞추기&rdquo;에서 귀사 서식의 머리글을 붙여넣어 저장한 뒤 복사하세요.
                </p>
              ) : null}
              <EcountPasteBox text={data.text} lineCount={data.matrix.length} isDefault={data.isDefault} />
              <div className="min-w-0">
                <h3 className="mb-1.5 text-sm font-semibold text-ink">머리글과 맞춰 보기(앞 {Math.min(PREVIEW_ROWS, data.matrix.length)}줄)</h3>
                <Table data-testid="ecount-preview">
                  <THead>
                    <tr>
                      {data.columns.map((c, i) => (
                        <TH key={i}>{c.header === "" ? "(빈 머리글)" : c.header}</TH>
                      ))}
                    </tr>
                  </THead>
                  <TBody>
                    {data.matrix.slice(0, PREVIEW_ROWS).map((cells, r) => (
                      <TR key={r}>
                        {cells.map((cell, i) => (
                          <TD key={i}>{cell}</TD>
                        ))}
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
              <div className="flex flex-col gap-1">
                <div>
                  <a href={ecountDownloadHref(kind, range)} className={buttonClass("secondary", "sm")} data-testid="ecount-download" download>머리글 포함 내려받기(CSV)</a>
                </div>
                <p className="text-sm text-muted">
                  내려받은 파일은 엑셀에서 열어 귀사 서식과 대조하는 용도입니다. 엑셀이 코드의 앞자리 0 을 지우거나 8자리 일자를 숫자로 바꿀 수 있으니, 이카운트에는 파일의 셀이 아니라 위 글상자의 글을 붙여넣으세요.
                </p>
              </div>
            </>
          )}
        </div>
      </Section>
    </div>
  );
}
