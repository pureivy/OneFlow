import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import type { BrochurePartnerRow } from "../queries";

const MASTER_PARTNERS = "/master?tab=partners";

/** 회사소개서 "주요 거래처"에 나가는 거래처. 노출 여부는 기준정보의 거래처에서 정한다(여기는 조회). */
export function BrochurePartnerList({ rows }: { rows: BrochurePartnerRow[] }) {
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-muted">
          소개서에 내보낼 거래처는{" "}
          <Link href={MASTER_PARTNERS} className="font-medium text-primary hover:underline">
            기준정보 &gt; 거래처
          </Link>
          의 &quot;회사소개서에 노출&quot;에서 정합니다.
        </p>
        <span className="text-sm text-muted" data-testid="company-count">{rows.length}건</span>
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title="소개서에 노출하는 거래처가 없습니다"
          description="기준정보의 거래처에서 &quot;회사소개서에 노출&quot;을 체크하면 여기에 나옵니다."
          action={
            <Link href={MASTER_PARTNERS} className="text-sm font-medium text-primary hover:underline">
              기준정보 &gt; 거래처로 가기
            </Link>
          }
        />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>코드</TH><TH>거래처명</TH><TH>구분</TH><TH>국가</TH><TH>거래 유형</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id}>
                <TD className="tabular-nums">{r.code}</TD>
                <TD className="font-medium text-ink">{r.name}</TD>
                <TD>{PARTNER_REGION_LABELS[r.region]}</TD>
                <TD>{r.country ?? ""}</TD>
                <TD>
                  <span className="flex flex-wrap gap-1">
                    {r.isCustomer ? <Badge tone="primary">매출처</Badge> : null}
                    {r.isSupplier ? <Badge tone="warning">매입처</Badge> : null}
                  </span>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </>
  );
}
