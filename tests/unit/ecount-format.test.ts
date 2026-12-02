import { describe, expect, it } from "vitest";
import {
  DEFAULT_ECOUNT_COLUMNS,
  DEFAULT_ECOUNT_COMMON,
  DEFAULT_ECOUNT_HEADERS,
  ECOUNT_MAX_COLUMNS,
  ECOUNT_SEQ_OVERFLOW_MESSAGE,
  allocateWon,
  blankCodeNotices,
  buildEcountRows,
  cleanCell,
  columnsFromHeaders,
  duplicateHeaders,
  ecountDate,
  isAmbiguousHeader,
  matchHeader,
  needsConfirm,
  normalizeHeader,
  parseHeaderPaste,
  plainNumber,
  quoteWarnings,
  renderEcountRows,
  sanitizeColumns,
  sanitizeCommon,
  sourceCheckText,
  toPasteText,
  unconfirmedColumns,
  type EcountCommon,
  type EcountDoc,
  type EcountDocLine,
} from "@/modules/reports/ecount-format";

/** 이카운트 올리기 자료의 순수 로직: 머리글 붙여넣기·별칭 짝짓기·줄 만들기·붙여넣기 글. */
const line = (extra: Partial<EcountDocLine> = {}): EcountDocLine => ({ itemCode: "FG-001", itemName: "[샘플] 제품 1", spec: null, qty: "200.000", unitPrice: "30000.00", supplyAmount: "6000000.00", vatAmount: "600000.00", supplyAmountKrw: "6000000.00", warehouseCodes: ["WH-F"], ...extra });
const doc = (extra: Partial<EcountDoc> = {}): EcountDoc => ({ date: "2026-12-01", docNo: "SI-2612-0001", note: "SI-2612-0001 SH-2612-0001", partnerCode: "C001", partnerName: "[샘플] 거래처 A", currency: "KRW", exchangeRate: "1.000000", overseas: false, supplyAmountKrw: "6000000.00", vatAmountKrw: "600000.00", lines: [line()], ...extra });
const COMMON: EcountCommon = { defaultWarehouse: "100", warehouseMap: { "WH-F": "300" }, vatType: { sales: { taxable: "11", zero: "12" }, purchases: { taxable: "21", zero: "22" } }, currencyMap: { USD: "00001" } };
const built = (kind: "sales" | "purchases", docs: EcountDoc[], common = COMMON) => {
  const result = buildEcountRows(kind, docs, common);
  if (!result.ok) throw new Error(result.error);
  return result;
};

describe("머리글 짝짓기", () => {
  it("공백·괄호·대소문자·전각 문자의 차이를 무시한다", () => {
    expect(normalizeHeader(" 단가 (VAT 포함) ")).toBe("단가vat포함");
    expect(normalizeHeader("공급가액［외화］")).toBe("공급가액외화");
    expect(normalizeHeader("거래처 코드")).toBe("거래처코드");
    expect(matchHeader("단가(VAT포함)")).toBe("unitPriceVat");
    expect(matchHeader("단가 ( vat 포함 )")).toBe("unitPriceVat");
    expect(matchHeader("공급가액 [외화]")).toBe("supplyForeign");
    expect(matchHeader("구분(거래유형)")).toBe("vatType");
  });

  it("별칭 표: 요청서의 머리글 예를 모두 짝짓는다", () => {
    const expected: Record<string, string> = {
      일자: "date", 판매일자: "date", 구매일자: "date", 전표일자: "date", 순번: "seq", 거래처코드: "partnerCode", 거래처명: "partnerName", 거래처: "partnerName",
      출하창고: "warehouse", 입고창고: "warehouse", 창고: "warehouse", 창고코드: "warehouse", 거래유형: "vatType", 구분: "vatType", 통화: "currency", 외화종류: "currency", 환율: "exchangeRate",
      품목코드: "itemCode", 품목명: "itemName", 품목: "itemName", 규격: "spec", 수량: "qty", 단가: "unitPrice", "단가(vat포함)": "unitPriceVat", 공급가액: "supplyKrw", "공급가액(원화)": "supplyKrw",
      외화금액: "supplyForeign", "공급가액[외화]": "supplyForeign", "공급가액(외화)": "supplyForeign", 부가세: "vat", 적요: "note",
    };
    for (const [header, source] of Object.entries(expected)) expect(matchHeader(header), header).toBe(source);
  });

  it("완전 일치만 짝이다: 비슷하지만 다른 머리글은 비워 둔다", () => {
    for (const header of ["업체전화번호", "대표자명", "미수금", "담당자", "프로젝트", "판매No.", "거래처코드명", "단가2", "품목그룹", ""]) expect(matchHeader(header), header).toBeNull();
    // "단가(vat포함)" 과 "단가", "거래처코드" 와 "거래처" 는 서로 다른 값이다
    expect([matchHeader("단가"), matchHeader("단가(vat포함)"), matchHeader("거래처"), matchHeader("거래처코드")]).toEqual(["unitPrice", "unitPriceVat", "partnerName", "partnerCode"]);
  });

  it("기본 열 구성은 17열이고 모두 짝이 있다", () => {
    expect(DEFAULT_ECOUNT_HEADERS).toHaveLength(17);
    expect(DEFAULT_ECOUNT_COLUMNS.map((c) => c.source)).toEqual(["date", "seq", "partnerCode", "partnerName", "warehouse", "vatType", "currency", "exchangeRate", "itemCode", "itemName", "spec", "qty", "unitPrice", "supplyForeign", "supplyKrw", "vat", "note"]);
  });
});

describe("뜻이 모호한 머리글", () => {
  it("거래처·품목·구분·창고는 값을 제안만 한다: 확인 전에는 '확인 필요'이고, 확인했거나 다른 값을 골랐으면 아니다", () => {
    for (const header of ["거래처", "품목", "구분", "창고", " 거래처 ", "(구분)"]) expect(isAmbiguousHeader(header), header).toBe(true);
    for (const header of ["거래처코드", "거래처명", "품목코드", "품목명", "구분(거래유형)", "거래유형", "출하창고", "입고창고", "창고코드", "단가", ""]) expect(isAmbiguousHeader(header), header).toBe(false);

    const columns = columnsFromHeaders(["일자", "거래처", "품목", "구분", "창고", "수량"]);
    // 제안은 요청서의 별칭 표 그대로 들어가지만 확인 표시가 없다
    expect(columns.map((c) => c.source)).toEqual(["date", "partnerName", "itemName", "vatType", "warehouse", "qty"]);
    expect(columns.every((c) => c.confirmed === undefined)).toBe(true);
    expect(unconfirmedColumns(columns)).toEqual([1, 2, 3, 4]);

    const fixed = [...columns];
    fixed[1] = { ...fixed[1], confirmed: true }; // 제안이 맞다고 확인
    fixed[2] = { header: "품목", source: "itemCode" }; // 다른 값을 직접 고름
    fixed[3] = { header: "구분", source: "blank" }; // 비워 둠
    fixed[4] = { header: "창고", source: "fixed", fixed: "100" }; // 고정값
    expect(fixed.map(needsConfirm)).toEqual([false, true, false, false, false, false]);
    expect(unconfirmedColumns(fixed)).toEqual([]);
  });

  it("확인 표시는 필요한 열에만 저장한다(모호하지 않은 열·다른 값을 고른 열의 confirmed 는 버린다)", () => {
    expect(sanitizeColumns([{ header: "거래처", source: "partnerName", confirmed: true }, { header: "거래처", source: "partnerCode", confirmed: true }, { header: "일자", source: "date", confirmed: true }, { header: "품목", source: "itemName", confirmed: "yes" }])).toEqual([
      { header: "거래처", source: "partnerName", confirmed: true },
      { header: "거래처", source: "partnerCode" },
      { header: "일자", source: "date" },
      { header: "품목", source: "itemName" },
    ]);
  });

  it("기본 열 구성(추정)의 '창고'도 확인이 필요하다", () => {
    expect(unconfirmedColumns(DEFAULT_ECOUNT_COLUMNS)).toEqual([4]);
    expect(DEFAULT_ECOUNT_COLUMNS[4]).toEqual({ header: "창고", source: "warehouse" });
  });
});

describe("머리글 붙여넣기", () => {
  it("탭으로 나뉜 한 줄: 칸마다 앞뒤 공백을 지우고, 가운데 빈 칸은 열로 남기고 맨 뒤 빈 칸만 버린다", () => {
    expect(parseHeaderPaste(" 일자\t 순번 \t\t거래처코드\t\t\r\n")).toEqual({ headers: ["일자", "순번", "", "거래처코드"], ignoredLines: 0 });
  });

  it("줄바꿈으로 나눠 붙여도 받는다(빈 줄은 건너뛴다)", () => {
    expect(parseHeaderPaste("일자\r\n순번\n\n  품목코드  \n")).toEqual({ headers: ["일자", "순번", "품목코드"], ignoredLines: 0 });
  });

  it("머리글과 자료 줄을 함께 붙여넣으면 탭이 든 첫 줄만 읽고 나머지는 버린다", () => {
    expect(parseHeaderPaste("\n일자\t순번\t품목코드\n20261201\t1\tFG-001\n20261201\t1\tFG-002\n")).toEqual({ headers: ["일자", "순번", "품목코드"], ignoredLines: 2 });
  });

  it("엑셀이 큰따옴표로 감싼 칸(칸 안의 줄바꿈·탭·따옴표): 한 칸으로 읽어 열 수와 뒤 열의 위치가 그대로다", () => {
    // 엑셀에서 '일자⏎(YYYYMMDD)' · '순번' · '비고 "참고"⏎둘째 줄' · '거래처코드' 네 칸을 복사한 글
    const pasted = '"일자\n(YYYYMMDD)"\t순번\t"비고 ""참고""\r\n둘째 줄"\t거래처코드\r\n';
    expect(parseHeaderPaste(pasted)).toEqual({ headers: ["일자 (YYYYMMDD)", "순번", '비고 "참고" 둘째 줄', "거래처코드"], ignoredLines: 0 });
    expect(columnsFromHeaders(parseHeaderPaste(pasted).headers).map((c) => c.source)).toEqual(["blank", "seq", "blank", "partnerCode"]);
    // 따옴표 칸 안의 탭도 칸의 일부다. 자료 줄이 따라와도 첫 줄만 읽는다
    expect(parseHeaderPaste('일자\t"품목\t코드"\t수량\n20261201\tFG-001\t1')).toEqual({ headers: ["일자", "품목 코드", "수량"], ignoredLines: 1 });
    // 한 줄에 하나씩 적은 글에서도 따옴표 칸을 한 머리글로 읽는다
    expect(parseHeaderPaste('"일자\n(YYYYMMDD)"\n순번\n')).toEqual({ headers: ["일자 (YYYYMMDD)", "순번"], ignoredLines: 0 });
  });

  it("짝이 맞지 않는 따옴표는 글자 그대로 읽는다(칸을 삼키지 않는다)", () => {
    expect(parseHeaderPaste('"일자\t순번\t품목코드').headers).toEqual(['"일자', "순번", "품목코드"]);
    expect(parseHeaderPaste('"특" 품목\t순번').headers).toEqual(['"특" 품목', "순번"]);
    expect(parseHeaderPaste('규격 5"\t수량').headers).toEqual(['규격 5"', "수량"]);
  });

  it("빈 글은 머리글이 없다", () => {
    expect(parseHeaderPaste("  \n\t\n")).toEqual({ headers: [], ignoredLines: 0 });
  });

  it("같은 머리글이 두 번 나와도 열을 합치지 않는다(위치가 뜻이다). 짝이 없는 머리글은 비워 둔다", () => {
    const columns = columnsFromHeaders(parseHeaderPaste("일자\t단가\t미수금\t단가\t\t적요").headers);
    expect(columns).toEqual([
      { header: "일자", source: "date" },
      { header: "단가", source: "unitPrice" },
      { header: "미수금", source: "blank" },
      { header: "단가", source: "unitPrice" },
      { header: "", source: "blank" },
      { header: "적요", source: "note" },
    ]);
    expect(duplicateHeaders(columns)).toEqual(["단가"]);
    expect(duplicateHeaders(DEFAULT_ECOUNT_COLUMNS)).toEqual([]);
  });
});

describe("저장된 설정 확인", () => {
  it("열 배열: 모양이 맞으면 그대로, 아니면 null", () => {
    expect(sanitizeColumns([{ header: "일자", source: "date" }, { header: "부서", source: "fixed", fixed: " 10\t" }, { header: "x", source: "blank", fixed: "버림" }])).toEqual([
      { header: "일자", source: "date" },
      { header: "부서", source: "fixed", fixed: "10" },
      { header: "x", source: "blank" },
    ]);
    for (const bad of [null, "x", [], {}, [{ header: "일자" }], [{ header: 1, source: "date" }], [{ header: "일자", source: "nope" }], [{ header: "일자", source: "fixed" }], [{ header: "가".repeat(101), source: "date" }], Array.from({ length: ECOUNT_MAX_COLUMNS + 1 }, () => ({ header: "a", source: "blank" }))]) {
      expect(sanitizeColumns(bad), JSON.stringify(bad)?.slice(0, 40)).toBeNull();
    }
  });

  it("공통 설정: 빈 대응은 버리고, 모양이 깨졌으면 null", () => {
    expect(sanitizeCommon({ defaultWarehouse: " 100 ", warehouseMap: { "WH-F": "300", "WH-C": " " }, vatType: { sales: { taxable: " 11 " }, purchases: { zero: "22" } }, currencyMap: { USD: "00001" } })).toEqual({
      defaultWarehouse: "100",
      warehouseMap: { "WH-F": "300" },
      vatType: { sales: { taxable: "11", zero: "" }, purchases: { taxable: "", zero: "22" } },
      currencyMap: { USD: "00001" },
    });
    expect(sanitizeCommon({})).toEqual(DEFAULT_ECOUNT_COMMON);
    // 판매·구매를 나누기 전의 이름(vatTypeTaxable·vatTypeZero)은 읽지 않는다: 판매용 코드가 구매 줄에 들어가지 않게
    expect(sanitizeCommon({ vatTypeTaxable: "11", vatTypeZero: "12" })).toEqual(DEFAULT_ECOUNT_COMMON);
    for (const bad of [null, [], "x", { defaultWarehouse: 1 }, { warehouseMap: [] }, { vatType: "11" }, { vatType: { sales: "11" } }, { vatType: { purchases: { zero: "1".repeat(31) } } }, { currencyMap: { USD: 1 } }]) expect(sanitizeCommon(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("줄 만들기", () => {
  it("일자는 8자리, 숫자는 뒤의 0 을 뗀다", () => {
    expect(ecountDate("2026-12-01")).toBe("20261201");
    expect(ecountDate("2026-01-09")).toHaveLength(8);
    expect([plainNumber("30000.00"), plainNumber("1.250"), plainNumber("0.000"), plainNumber("1400.000000")]).toEqual(["30000", "1.25", "0", "1400"]);
  });

  it("원화 판매: 줄 스냅샷 값 그대로(정수), 통화·환율·외화금액은 비운다. 창고·거래유형은 공통 설정의 코드", () => {
    const { rows, summary } = built("sales", [doc()]);
    expect(rows).toHaveLength(1);
    expect(rows[0].warnings).toEqual([]);
    expect(rows[0].values).toEqual({
      date: "20261201", seq: "1", partnerCode: "C001", partnerName: "[샘플] 거래처 A", warehouse: "300", vatType: "11", currency: "", exchangeRate: "", itemCode: "FG-001", itemName: "[샘플] 제품 1", spec: "",
      qty: "200", unitPrice: "30000", unitPriceVat: "33000", supplyForeign: "", supplyKrw: "6000000", vat: "600000", note: "SI-2612-0001 SH-2612-0001", docNo: "SI-2612-0001",
    });
    expect(summary).toEqual({ lineCount: 1, voucherCount: 1, supply: "6000000.00", vat: "600000.00", total: "6600000.00" });
  });

  it("순번: 같은 전표의 줄은 같은 순번, 전표 순서대로 1부터. 줄이 없는 전표는 순번을 쓰지 않는다", () => {
    const two = doc({ docNo: "SI-2", supplyAmountKrw: "6100000.00", vatAmountKrw: "610000.00", lines: [line(), line({ itemCode: "FG-002", qty: "10.000", unitPrice: "10000.00", supplyAmount: "100000.00", vatAmount: "10000.00", supplyAmountKrw: "100000.00" })] });
    const { rows, summary } = built("sales", [doc(), doc({ docNo: "빈 전표", lines: [] }), two, doc({ date: "2026-12-09", docNo: "SI-3" })]);
    expect(rows.map((r) => `${r.values.seq}:${r.values.docNo}:${r.values.itemCode}`)).toEqual(["1:SI-2612-0001:FG-001", "2:SI-2:FG-001", "2:SI-2:FG-002", "3:SI-3:FG-001"]);
    expect(summary).toMatchObject({ lineCount: 4, voucherCount: 3, supply: "18100000.00", vat: "1810000.00" });
  });

  it("전표가 9,999건을 넘으면 만들지 않는다", () => {
    const docs = Array.from({ length: 10_000 }, () => doc());
    expect(buildEcountRows("sales", docs, COMMON)).toEqual({ ok: false, error: ECOUNT_SEQ_OVERFLOW_MESSAGE });
    const ok = built("sales", docs.slice(0, 9_999));
    expect(ok.rows[9_998].values.seq).toBe("9999");
  });

  it("외화·영세율: 통화 코드 대응·환율·외화금액 + 원화 공급가액(정수). 부가세 0, 영세율 거래유형, 단가는 외화 단가", () => {
    const usd = doc({ currency: "USD", exchangeRate: "1400.000000", overseas: true, supplyAmountKrw: "84000000.00", vatAmountKrw: "0.00", partnerCode: "C002", lines: [line({ qty: "2.000", unitPrice: "30000.00", supplyAmount: "60000.00", vatAmount: "0.00", supplyAmountKrw: "84000000.00" })] });
    const { rows } = built("sales", [usd]);
    expect(rows[0].values).toMatchObject({ currency: "00001", exchangeRate: "1400", supplyForeign: "60000", supplyKrw: "84000000", vat: "0", vatType: "12", unitPrice: "30000", unitPriceVat: "30000" });
    // 통화 대응이 없으면 OneFlow 통화 코드 그대로
    expect(built("sales", [usd], { ...COMMON, currencyMap: {} }).rows[0].values.currency).toBe("USD");
    // 구매는 구매용 코드를 쓴다(판매 코드가 구매 줄에 들어가지 않는다)
    const imported = doc({ overseas: true, supplyAmountKrw: "6000000.00", vatAmountKrw: "0.00", lines: [line({ vatAmount: "0.00" })] });
    expect(built("purchases", [doc(), imported]).rows.map((r) => r.values.vatType)).toEqual(["21", "22"]);
    expect(built("sales", [doc(), imported]).rows.map((r) => r.values.vatType)).toEqual(["11", "12"]);
    expect(built("purchases", [doc(), imported], { ...COMMON, vatType: { ...COMMON.vatType, purchases: { taxable: "", zero: "" } } }).rows.map((r) => r.values.vatType)).toEqual(["", ""]);
    // 거래유형 코드를 비워 두면 칸이 빈다
    expect(built("sales", [usd, doc()], DEFAULT_ECOUNT_COMMON).rows.map((r) => [r.values.vatType, r.values.warehouse])).toEqual([["", ""], ["", ""]]);
  });

  it("영세율은 해외 거래처이면서 부가세 0 일 때만이다. 금액만으로 정하지 않고, 지역과 부가세가 어긋나면 과세 코드 + 첫 줄 경고", () => {
    // 국내 거래처의 공급가 3원 전표: 부가세가 반올림으로 0 이지만 과세다
    const tiny = doc({ supplyAmountKrw: "3.00", vatAmountKrw: "0.00", lines: [line({ qty: "1.000", unitPrice: "1.00", supplyAmount: "1.00", vatAmount: "0.00", supplyAmountKrw: "1.00" }), line({ qty: "2.000", unitPrice: "1.00", supplyAmount: "2.00", vatAmount: "0.00", supplyAmountKrw: "2.00" })] });
    const a = built("sales", [tiny]).rows;
    expect(a.map((r) => r.values.vatType)).toEqual(["11", "11"]);
    expect(a.map((r) => r.warnings)).toEqual([[expect.stringContaining("국내 거래처인데 부가세가 0")], []]);
    // 해외 거래처인데 부가세가 있는 전표(거래처 지역을 나중에 바꾼 경우): 영세율 코드를 넣지 않는다
    const b = built("sales", [doc({ overseas: true })]).rows;
    expect(b[0].values).toMatchObject({ vatType: "11", vat: "600000", unitPriceVat: "33000" });
    expect(b[0].warnings).toEqual([expect.stringContaining("해외 거래처인데 부가세가 있는")]);
    // 금액이 0 인 국내 전표는 경고하지 않는다
    expect(built("sales", [doc({ supplyAmountKrw: "0.00", vatAmountKrw: "0.00", lines: [line({ unitPrice: "0.00", supplyAmount: "0.00", vatAmount: "0.00", supplyAmountKrw: "0.00" })] })]).rows[0].warnings).toEqual([]);
  });

  it("단가(부가세 포함): 원화는 원 단위로 반올림(정수), 외화 과세 줄은 소수 둘째 자리", () => {
    const krw = built("sales", [doc({ lines: [line({ unitPrice: "333.00" }), line({ unitPrice: "335.00" }), line({ unitPrice: "30000.00" })], supplyAmountKrw: "18000000.00", vatAmountKrw: "1800000.00" })]).rows;
    expect(krw.map((r) => r.values.unitPriceVat)).toEqual(["366", "369", "33000"]); // 366.3 → 366, 368.5 → 369
    expect(krw.every((r) => /^\d+$/.test(r.values.unitPriceVat))).toBe(true);
    const usdTaxed = built("sales", [doc({ currency: "USD", exchangeRate: "1400.000000", lines: [line({ unitPrice: "3.33" })] })]).rows;
    expect(usdTaxed[0].values.unitPriceVat).toBe("3.66"); // 3.663 → 3.66
  });

  it("원화 정수: 줄마다 원 단위로 반올림하고 마지막 줄에서 전표 합계(머리의 반올림)와 맞춘다", () => {
    expect(allocateWon(["100.00", "200.00"], "300.00")).toEqual(["100", "200"]);
    expect(allocateWon(["33.33", "33.33", "33.34"], "100.00")).toEqual(["33", "33", "34"]);
    expect(allocateWon(["0.50", "0.50", "0.50"], "1.50")).toEqual(["1", "1", "0"]);
    expect(allocateWon(["10.40", "10.40"], "20.80")).toEqual(["10", "11"]);
    expect(allocateWon([], "0")).toEqual([]);
    // 외화 전표: 줄의 원화 환산에 원 미만이 있다(1.11 USD × 1,333.33 = 1,479.9963 → 1,480.00 / 0.01 × 1,333.33 = 13.33)
    const fx = doc({ currency: "USD", exchangeRate: "1333.330000", overseas: true, supplyAmountKrw: "1506.66", vatAmountKrw: "0.00", lines: [line({ unitPrice: "1.11", qty: "1.000", supplyAmount: "1.11", vatAmount: "0.00", supplyAmountKrw: "1480.00" }), line({ unitPrice: "0.01", qty: "1.000", supplyAmount: "0.01", vatAmount: "0.00", supplyAmountKrw: "13.33" }), line({ unitPrice: "0.01", qty: "1.000", supplyAmount: "0.01", vatAmount: "0.00", supplyAmountKrw: "13.33" })] });
    const { rows, summary } = built("sales", [fx]);
    expect(rows.map((r) => r.values.supplyKrw)).toEqual(["1480", "13", "14"]);
    expect(rows.every((r) => /^\d+$/.test(r.values.supplyKrw) && /^\d+$/.test(r.values.vat))).toBe(true);
    expect(summary.supply).toBe("1507.00");
  });

  it("창고: 창고별 대응 → 없으면 기본. 이카운트 창고가 다른 여러 창고에서 나간 줄은 기본 코드 + 경고", () => {
    const rows = built("sales", [doc({ lines: [line({ warehouseCodes: ["WH-C"] }), line({ warehouseCodes: [] }), line({ warehouseCodes: ["WH-F", "WH-C"] }), line({ warehouseCodes: ["WH-C", "WH-R"] })], supplyAmountKrw: "24000000.00", vatAmountKrw: "2400000.00" })]).rows;
    expect(rows.map((r) => r.values.warehouse)).toEqual(["100", "100", "100", "100"]);
    expect(rows.map((r) => r.warnings.length)).toEqual([0, 0, 1, 0]);
    expect(rows[2].warnings[0]).toContain("여러 창고");
  });

  it("구매: 수량이 소수 2자리를 넘으면 자르지 않고 경고한다. 판매는 경고하지 않는다", () => {
    const purchase = doc({ docNo: "PR-2612-0001", note: "PR-2612-0001", lines: [line({ itemCode: "RM-001", qty: "12.345", unitPrice: "4000.00", supplyAmount: "49380.00", vatAmount: "4938.00", supplyAmountKrw: "49380.00" }), line({ itemCode: "RM-001", qty: "12.340", unitPrice: "4000.50", supplyAmount: "49366.00", vatAmount: "4937.00", supplyAmountKrw: "49366.00" })], supplyAmountKrw: "98746.00", vatAmountKrw: "9875.00" });
    const { rows } = built("purchases", [purchase]);
    expect(rows.map((r) => r.values.qty)).toEqual(["12.345", "12.34"]);
    expect(rows[0].warnings).toEqual([expect.stringContaining("소수 2자리를 넘습니다")]);
    expect(rows[1].warnings).toEqual([expect.stringContaining("원화 단가 4000.5 에 소수")]);
    expect(built("sales", [purchase]).rows[0].warnings).toEqual([]);
  });
});

describe("내보내는 글", () => {
  it("칸 안의 탭·줄바꿈은 빈칸으로 바꾼다", () => {
    expect(cleanCell(" 가\t나\r\n다\n\n라 ")).toBe("가 나 다 라");
  });

  it("열 설정 순서대로: 비워 둠은 빈 칸, 고정값은 모든 줄에 같은 글자. 탭 구분·머리글 없음·수식 방지 접두 없음", () => {
    const { rows } = built("sales", [doc({ partnerName: "=거래처\tA", note: "-메모\n둘째 줄" }), doc({ date: "2026-12-09" })]);
    const columns = sanitizeColumns([{ header: "일자", source: "date" }, { header: "순번", source: "seq" }, { header: "담당자", source: "blank" }, { header: "거래처명", source: "partnerName" }, { header: "부서", source: "fixed", fixed: "10" }, { header: "수량", source: "qty" }, { header: "적요", source: "note" }])!;
    const matrix = renderEcountRows(columns, rows);
    expect(matrix).toEqual([
      ["20261201", "1", "", "=거래처 A", "10", "200", "-메모 둘째 줄"],
      ["20261209", "2", "", "[샘플] 거래처 A", "10", "200", "SI-2612-0001 SH-2612-0001"],
    ]);
    const text = toPasteText(matrix);
    expect(text).toBe("20261201\t1\t\t=거래처 A\t10\t200\t-메모 둘째 줄\n20261209\t2\t\t[샘플] 거래처 A\t10\t200\tSI-2612-0001 SH-2612-0001");
    expect(text).not.toContain("'");
    expect(text.split("\n").every((l) => l.split("\t").length === columns.length)).toBe(true);
    expect(toPasteText(matrix, "\r\n").split("\r\n")).toHaveLength(2);
    expect(toPasteText([])).toBe("");
  });

  it("큰따옴표는 바꾸지 않는다. 큰따옴표로 시작하는 칸이 있는 줄은 경고한다(내보내는 칸만 본다)", () => {
    const { rows } = built("sales", [doc({ partnerName: '"특" 거래처', note: '"메모' }), doc({ lines: [line({ itemName: '소스 5" 용기' })] })]);
    const columns = sanitizeColumns([{ header: "일자", source: "date" }, { header: "거래처명", source: "partnerName" }, { header: "품목명", source: "itemName" }])!;
    const matrix = renderEcountRows(columns, rows);
    expect(toPasteText(matrix)).toBe('20261201\t"특" 거래처\t[샘플] 제품 1\n20261201\t[샘플] 거래처 A\t소스 5" 용기');
    // 첫 줄만: 거래처명이 " 로 시작한다. 적요('"메모')는 내보내지 않는 열이라 보지 않고, 가운데의 " 는 경고하지 않는다
    expect(quoteWarnings(matrix)).toEqual([{ row: 1, message: expect.stringContaining('큰따옴표(")로 시작하는 칸이 있습니다("특" 거래처)') }]);
    // 고정값도 내보내는 칸이다
    expect(quoteWarnings(renderEcountRows([{ header: "부서", source: "fixed", fixed: '"A"' }], rows)).map((w) => w.row)).toEqual([1, 2]);
    expect(quoteWarnings([])).toEqual([]);
  });

  it("거래유형·창고 칸이 빈 줄 수를 자료 단위로 알린다(그 열이 서식에 있을 때만)", () => {
    const { rows } = built("purchases", [doc(), doc({ overseas: true, vatAmountKrw: "0.00", lines: [line({ vatAmount: "0.00", warehouseCodes: [] })] })], { ...DEFAULT_ECOUNT_COMMON, warehouseMap: { "WH-F": "300" }, vatType: { sales: { taxable: "11", zero: "12" }, purchases: { taxable: "21", zero: "" } } });
    expect(rows.map((r) => [r.values.vatType, r.values.warehouse])).toEqual([["21", "300"], ["", ""]]);
    const notices = blankCodeNotices("purchases", DEFAULT_ECOUNT_COLUMNS, rows);
    expect(notices).toEqual([expect.stringContaining("거래유형 칸이 1줄 비어 있습니다"), expect.stringContaining("창고 칸이 1줄 비어 있습니다")]);
    expect(notices[0]).toContain("구매 거래유형 코드");
    // 그 열이 서식에 없으면 알리지 않는다. 다 채워졌으면 알림이 없다
    expect(blankCodeNotices("purchases", [{ header: "일자", source: "date" }], rows)).toEqual([]);
    expect(blankCodeNotices("sales", DEFAULT_ECOUNT_COLUMNS, built("sales", [doc()]).rows)).toEqual([]);
  });

  it("화면 합과의 대조 문구: 같으면 같다고, 다르면 차이를 원 미만까지 적는다", () => {
    expect(sourceCheckText("9480000.00", "9480000.00")).toBe("공급가액 합과 같습니다.");
    expect(sourceCheckText("1506.66", "1507.00")).toContain("0.34원 차이");
    expect(sourceCheckText("56000000.40", "56000000.00")).toContain("0.40원 차이");
  });
});
