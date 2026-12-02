import { describe, expect, it } from "vitest";
import { CSV_BOM, decodeCsvBytes, parseCsv, toCsv } from "@/lib/csv";
import { exportPermission, isExportDataset, EXPORT_DATASETS } from "@/modules/reports/export";
import { IMPORT_HEADERS, IMPORT_KINDS, MAX_IMPORT_CHARS, MAX_IMPORT_FILE_BYTES, importFileTooLarge, importTemplateCsv } from "@/modules/master/import-format";
import { addMonths, monthEndOf, monthRangeThrough, monthStartOf, parseMonth, parseRange } from "@/modules/reports/period";

describe("CSV(lib/csv)", () => {
  it("BOM 으로 시작하고 CRLF 로 끝난다. 쉼표·큰따옴표·줄바꿈이 든 칸은 따옴표로 감싸고 따옴표는 두 번 쓴다", () => {
    const csv = toCsv(["이름", "금액"], [['가 "나", 다', "1000.00"], ["줄\n바꿈", "-5.50"], ["", null]]);
    expect(csv).toBe(`${CSV_BOM}이름,금액\r\n"가 ""나"", 다",1000.00\r\n"줄\n바꿈",-5.50\r\n,\r\n`);
  });

  it("수식으로 읽힐 글자(= + - @)로 시작하는 글은 앞에 ' 를 붙인다. 숫자(음수 포함)는 그대로 둔다", () => {
    const [, row] = parseCsv(toCsv(["a", "b", "c", "d", "e"], [["=SUM(A1)", "-1200.50", "+82-10", "@x", "-메모"]]))!;
    expect(row).toEqual(["'=SUM(A1)", "-1200.50", "'+82-10", "'@x", "'-메모"]);
  });

  it("왕복: toCsv 로 쓴 것을 parseCsv 가 그대로 읽는다(빈 줄은 건너뛰고 BOM 은 뗀다)", () => {
    const rows = [['"따옴표"', "a,b", "여러\r\n줄"], ["", " 앞뒤 공백 ", "끝"]];
    expect(parseCsv(toCsv(["x", "y", "z"], rows))).toEqual([["x", "y", "z"], ...rows]);
    expect(parseCsv("a,b\n\n1,2\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv('a,"닫히지 않음')).toBeNull();
  });

  it("바이트 해석: UTF-8(BOM 유무), 엑셀이 저장한 EUC-KR 도 읽는다", () => {
    const utf8 = new TextEncoder().encode(`${CSV_BOM}품목,수량`);
    expect(parseCsv(decodeCsvBytes(utf8)!)).toEqual([["품목", "수량"]]);
    // "품목" 의 EUC-KR 바이트
    expect(decodeCsvBytes(new Uint8Array([0xc7, 0xb0, 0xb8, 0xf1]))).toBe("품목");
  });
});

describe("내보내기·가져오기 양식", () => {
  it("데이터셋 이름과 권한: 금액이 없는 입출고 내역만 inventory.view, 나머지는 export.run", () => {
    expect([...EXPORT_DATASETS]).toEqual(["sales", "purchases", "payments", "partner-balances", "stock", "ledger", "orders", "pnl"]);
    for (const d of EXPORT_DATASETS) expect(exportPermission(d)).toBe(d === "ledger" ? "inventory.view" : "export.run");
    expect(isExportDataset("users")).toBe(false);
    expect(isExportDataset("__proto__")).toBe(false);
  });

  it("가져오기 양식은 머리글 한 줄 + 예시 한 줄이고, 머리글이 고정 양식과 같다", () => {
    for (const kind of IMPORT_KINDS) {
      const table = parseCsv(importTemplateCsv(kind))!;
      expect(table).toHaveLength(2);
      expect(table[0]).toEqual([...IMPORT_HEADERS[kind]]);
      expect(table[1]).toHaveLength(IMPORT_HEADERS[kind].length);
    }
  });
});

describe("가져오기 파일 크기(읽기 전에 거른다)", () => {
  it("글자 수 한도의 글자가 모두 한글(UTF-8 3바이트)이어도 통과하고, 그보다 크면 읽지 않는다", () => {
    expect(MAX_IMPORT_FILE_BYTES).toBe(MAX_IMPORT_CHARS * 3);
    expect(new TextEncoder().encode("가".repeat(1000)).length).toBe(3000);
    expect(importFileTooLarge(0)).toBe(false);
    expect(importFileTooLarge(MAX_IMPORT_FILE_BYTES)).toBe(false);
    expect(importFileTooLarge(MAX_IMPORT_FILE_BYTES + 1)).toBe(true);
    expect(importFileTooLarge(500 * 1024 * 1024)).toBe(true);
  });
});

describe("보고 기간(reports/period)", () => {
  it("달 계산", () => {
    expect(monthStartOf("2026-12-09")).toBe("2026-12-01");
    expect(addMonths("2026-12-01", -5)).toBe("2026-07-01");
    expect(addMonths("2026-12-01", 1)).toBe("2027-01-01");
    expect(monthEndOf("2028-02-01")).toBe("2028-02-29");
    expect(parseMonth("2026-12")).toBe("2026-12-01");
    expect(parseMonth("2026-13")).toBeNull();
    expect(parseMonth("2026-12-01")).toBeNull();
    expect(parseMonth(undefined)).toBeNull();
  });

  it("월 범위: 지난 달은 말일까지, 이번 달은 기준일까지, 오지 않은 달은 없음", () => {
    expect(monthRangeThrough("2026-11-01", "2026-12-09")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(monthRangeThrough("2026-12-01", "2026-12-09")).toEqual({ from: "2026-12-01", to: "2026-12-09" });
    expect(monthRangeThrough("2027-01-01", "2026-12-09")).toBeNull();
  });

  it("기간 파라미터: 비었거나 잘못됐으면 이번 달 1일 ~ 기준일, 뒤집혔으면 바로잡는다", () => {
    const def = { from: "2026-12-01", to: "2026-12-09" };
    expect(parseRange(undefined, undefined, "2026-12-09")).toEqual(def);
    expect(parseRange("어제", "2026-99-99", "2026-12-09")).toEqual(def);
    expect(parseRange("2026-11-10", "2026-11-20", "2026-12-09")).toEqual({ from: "2026-11-10", to: "2026-11-20" });
    const swapped = parseRange("2026-11-20", "2026-11-10", "2026-12-09");
    expect(swapped.from <= swapped.to).toBe(true);
  });
});
