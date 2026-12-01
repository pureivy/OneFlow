import type { StatementSnapshot } from "@/db/schema";
import { dec, toAmount, toQty } from "@/lib/decimal";

/**
 * 거래명세서 금액 계산(순수 함수). 출고 확정의 스냅샷, 현황판 매출, M10 의 매출 생성이 같은 식을 쓴다.
 * - 공급가 = 수량 × 단가. 부가세 = 공급가의 10%. 해외 거래처는 영세율(0), 교환·샘플 출고는 단가 0 이라 금액이 0 이다.
 * - 원화는 원 단위(소수 없음), 그 밖의 통화는 소수 둘째 자리에서 반올림한다.
 */
export const VAT_RATE = "0.1";

export type StatementLineInput = { itemCode: string; itemName: string; spec: string | null; unit: string; qty: string; unitPrice: string };

export function computeStatementAmounts(
  lines: readonly StatementLineInput[],
  options: { currency: string; taxFree: boolean },
): Pick<StatementSnapshot, "lines" | "supplyAmount" | "vatAmount" | "totalAmount"> {
  const scale = options.currency === "KRW" ? 0 : 2;
  let supply = dec(0);
  let vat = dec(0);
  const out = lines.map((l) => {
    const lineSupply = dec(l.qty).times(l.unitPrice).round(scale, 1);
    const lineVat = options.taxFree ? dec(0) : lineSupply.times(VAT_RATE).round(scale, 1);
    supply = supply.plus(lineSupply);
    vat = vat.plus(lineVat);
    return { ...l, qty: toQty(l.qty), unitPrice: toAmount(l.unitPrice), supplyAmount: toAmount(lineSupply), vatAmount: toAmount(lineVat) };
  });
  return { lines: out, supplyAmount: toAmount(supply), vatAmount: toAmount(vat), totalAmount: toAmount(supply.plus(vat)) };
}
