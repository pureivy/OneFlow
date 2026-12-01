import { sql } from "drizzle-orm";
import type { Tx } from "./db";

/**
 * 문서번호 채번: `SO-2612-0001` 형식(접두-YYMM-4자리).
 * 한 문장(INSERT … ON CONFLICT DO UPDATE … RETURNING)으로 증가시키므로 동시 요청에도 겹치지 않는다.
 * @param dateStr 업무일자 "YYYY-MM-DD" (lib/clock 의 today())
 */
export async function nextDocNo(tx: Tx, prefix: string, dateStr: string): Promise<string> {
  if (!/^[A-Z]{2,4}$/.test(prefix)) throw new Error(`문서 접두가 올바르지 않습니다: ${prefix}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error(`날짜 형식이 아닙니다: ${dateStr}`);
  const period = dateStr.slice(2, 4) + dateStr.slice(5, 7);
  const result = await tx.execute<{ last_no: number }>(sql`
    insert into doc_sequence (prefix, period, last_no)
    values (${prefix}, ${period}, 1)
    on conflict (prefix, period) do update set last_no = doc_sequence.last_no + 1
    returning last_no
  `);
  const no = Number(result.rows[0].last_no);
  return `${prefix}-${period}-${String(no).padStart(4, "0")}`;
}
