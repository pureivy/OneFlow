import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";

/**
 * 목록 위의 조건 폼(서버 컴포넌트, GET). 넘긴 칸만 그린다. 쪽 번호는 싣지 않아 조건을 바꾸면 1쪽으로 간다.
 * hidden: 탭처럼 조건과 함께 유지할 값. 이름: 기간 from/to, 거래처 partner, 검색 q.
 */
export function ListFilter({
  basePath,
  hidden = {},
  period,
  partner,
  search,
  testId = "list-filter",
}: {
  basePath: string;
  hidden?: Record<string, string | null | undefined>;
  period?: { from: string | null; to: string | null };
  partner?: { value: number | null; options: { id: number; name: string }[]; label?: string };
  search?: { value: string | null; label: string };
  testId?: string;
}) {
  const active = Boolean(period?.from || period?.to || partner?.value || search?.value);
  const clearHref = (() => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(hidden)) if (v) qs.set(k, v);
    const s = qs.toString();
    return s ? `${basePath}?${s}` : basePath;
  })();
  return (
    <form method="get" action={basePath} className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center" data-testid={testId}>
      {Object.entries(hidden).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      {period ? (
        <>
          <Input type="date" name="from" aria-label="시작일" defaultValue={period.from ?? ""} className="sm:w-40" />
          <Input type="date" name="to" aria-label="끝일" defaultValue={period.to ?? ""} className="sm:w-40" />
        </>
      ) : null}
      {partner ? (
        <Select name="partner" aria-label={partner.label ?? "거래처"} defaultValue={partner.value ?? ""} className="col-span-2 sm:col-span-1 sm:w-48">
          <option value="">모든 거래처</option>
          {partner.options.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </Select>
      ) : null}
      {search ? <Input type="search" name="q" aria-label={search.label} placeholder={search.label} defaultValue={search.value ?? ""} maxLength={50} className="col-span-2 sm:col-span-1 sm:w-48" /> : null}
      <button type="submit" className={buttonClass("secondary", "md")}>조회</button>
      {active ? (
        <Link href={clearHref} className={buttonClass("ghost", "md")}>조건 지우기</Link>
      ) : null}
    </form>
  );
}
