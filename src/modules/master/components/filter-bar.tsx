import Form from "next/form";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";

export type FilterSelect = {
  name: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
};

/**
 * 목록의 검색·필터 줄. 상태는 URL(?tab=…&q=…&status=…)에 둔다.
 * 제출하면 같은 화면이 새 조건으로 다시 조회된다.
 */
export function FilterBar({
  tab,
  q,
  placeholder,
  selects,
}: {
  tab: string;
  q: string;
  placeholder: string;
  selects: FilterSelect[];
}) {
  const filtered = q !== "" || selects.some((s) => s.value !== s.options[0]?.value);
  // 적용된 조건이 바뀌면 입력 칸도 그 값으로 다시 시작한다.
  const key = [tab, q, ...selects.map((s) => s.value)].join("|");
  return (
    <Form key={key} action="/master" className="flex flex-wrap items-end gap-2" role="search">
      <input type="hidden" name="tab" value={tab} />
      <Input name="q" defaultValue={q} placeholder={placeholder} aria-label="검색어" maxLength={100} className="w-56" />
      {selects.map((s) => (
        <Select key={s.name} name={s.name} defaultValue={s.value} aria-label={s.label} className="w-auto">
          {s.options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      ))}
      <Button type="submit" variant="secondary">검색</Button>
      {filtered ? (
        <Link href={`/master?tab=${encodeURIComponent(tab)}`} className={buttonClass("ghost")}>초기화</Link>
      ) : null}
    </Form>
  );
}
