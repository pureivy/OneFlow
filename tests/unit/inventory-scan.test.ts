import { describe, expect, it } from "vitest";
import { barcodePng, barcodeSvg } from "@/lib/labels";
import { normalizeDate, parseOpeningPaste } from "@/modules/inventory/opening-paste";
import {
  createScanBuffer,
  formatLotNo,
  isExpiredOn,
  isLotLabelShape,
  lotLabelValue,
  lotNoPrefix,
  nextLotSeq,
  parseScan,
  suggestExpiresOn,
} from "@/modules/inventory/scan";

describe("LOT 라벨 값", () => {
  it("숫자 10자리이고 LOT id 마다 다르다", () => {
    const values = [1, 2, 10, 123, 999_999_999].map(lotLabelValue);
    for (const v of values) expect(v).toMatch(/^[0-9]{10}$/);
    expect(new Set(values).size).toBe(values.length);
    // 앞 9자리는 id, 끝자리는 Luhn 검증 숫자(손으로 계산한 값)
    expect(lotLabelValue(1)).toBe("0000000018");
    expect(lotLabelValue(123)).toBe("0000001230");
  });

  it("만들 수 없는 id 는 거부한다", () => {
    for (const bad of [0, -1, 1.5, 1_000_000_000, Number.NaN]) expect(() => lotLabelValue(bad)).toThrow();
  });
});

describe("parseScan", () => {
  it("LOT 라벨(10자리 + 검증 숫자 일치)을 LOT 으로 읽고 id 를 되돌린다", () => {
    for (const id of [1, 42, 98_765, 999_999_999]) {
      expect(parseScan(lotLabelValue(id))).toEqual({ kind: "lot", barcode: lotLabelValue(id), lotId: id });
    }
    expect(parseScan(`  ${lotLabelValue(7)}\n`)).toMatchObject({ kind: "lot", lotId: 7 });
  });

  it("10자리인데 검증 숫자가 틀리면 알 수 없음이다(한 자리 오타가 다른 LOT 으로 읽히지 않는다)", () => {
    const good = lotLabelValue(42);
    for (let position = 0; position < good.length; position++) {
      const wrongDigit = String((Number(good[position]) + 1) % 10);
      const typo = good.slice(0, position) + wrongDigit + good.slice(position + 1);
      expect(parseScan(typo), typo).toEqual({ kind: "unknown", raw: typo });
    }
    expect(parseScan("0000000000")).toEqual({ kind: "unknown", raw: "0000000000" });
  });

  it("10자리가 아닌 숫자는 품목 바코드다(시드 8자리, 12·13자리 상품 바코드)", () => {
    expect(parseScan("10000001")).toEqual({ kind: "item", barcode: "10000001" });
    expect(parseScan("990000000001")).toEqual({ kind: "item", barcode: "990000000001" });
    expect(parseScan("8801234567893")).toEqual({ kind: "item", barcode: "8801234567893" });
    expect(isLotLabelShape("10000001")).toBe(false);
    expect(isLotLabelShape("1234567890")).toBe(true);
  });

  it("빈 값·글자 섞임·너무 긴 값은 알 수 없음이다", () => {
    for (const raw of ["", "   ", "LOT:123", "12-34", "ㅣㅐㅅ", "1".repeat(31)]) {
      expect(parseScan(raw).kind, JSON.stringify(raw)).toBe("unknown");
    }
  });
});

describe("LOT 번호", () => {
  it("lot_no = {품목코드}-{YYMMDD}-{seq 2자리}", () => {
    expect(lotNoPrefix("FG-001", "2026-11-10")).toBe("FG-001-261110");
    expect(formatLotNo("FG-001", "2026-11-10", 1)).toBe("FG-001-261110-01");
    expect(formatLotNo("RM_A", "2027-01-05", 12)).toBe("RM_A-270105-12");
    expect(formatLotNo("FG-001", "2026-11-10", 100)).toBe("FG-001-261110-100");
    expect(() => formatLotNo("FG-001", "2026-11-10", 0)).toThrow();
    expect(() => formatLotNo("FG-001", "26-11-10", 1)).toThrow();
  });

  it("다음 순번은 같은 앞부분의 가장 큰 순번 + 1 이고, 다른 날짜·다른 형식은 세지 않는다", () => {
    const prefix = "FG-001-261110";
    expect(nextLotSeq(prefix, [])).toBe(1);
    expect(nextLotSeq(prefix, ["FG-001-261110-01", "FG-001-261110-03"])).toBe(4);
    expect(nextLotSeq(prefix, ["FG-001-261111-09", "FG-001-261110-수기", "FG-001-2611100-05"])).toBe(1);
  });

  it("소비기한 제안 = 제조일 + 기준일수, 둘 중 하나가 없으면 없음", () => {
    expect(suggestExpiresOn("2026-11-10", 365)).toBe("2027-11-10");
    expect(suggestExpiresOn("2026-12-31", 1)).toBe("2027-01-01");
    expect(suggestExpiresOn(null, 365)).toBeNull();
    expect(suggestExpiresOn("2026-11-10", null)).toBeNull();
  });
});

describe("스캐너 입력 버퍼", () => {
  const type = (buffer: ReturnType<typeof createScanBuffer>, text: string, startAt: number, inEditable = false) => {
    let at = startAt;
    let result: string | null = null;
    for (const key of [...text, "Enter"]) result = buffer.push({ key, at: (at += 10), inEditable });
    return result;
  };

  it("연달아 들어온 글자를 모아 Enter 에서 돌려주고 비운다", () => {
    const buffer = createScanBuffer();
    expect(type(buffer, "0000000018", 1000)).toBe("0000000018");
    expect(buffer.peek()).toBe("");
    expect(type(buffer, "10000001", 5000)).toBe("10000001");
  });

  it("입력란에 포커스가 있는 동안의 키는 무시한다", () => {
    const buffer = createScanBuffer();
    expect(type(buffer, "0000000018", 1000, true)).toBeNull();
    // 폼에 치던 글자가 뒤이은 스캔에 붙지 않는다.
    buffer.push({ key: "9", at: 2000, inEditable: false });
    buffer.push({ key: "9", at: 2010, inEditable: true });
    expect(type(buffer, "10000001", 2020)).toBe("10000001");
  });

  it("키 사이가 벌어지면 앞의 것을 버리고, 너무 짧은 입력과 조합키는 스캔이 아니다", () => {
    const buffer = createScanBuffer({ maxGapMs: 300, minLength: 3 });
    buffer.push({ key: "7", at: 1000, inEditable: false });
    expect(type(buffer, "10000001", 2000)).toBe("10000001");
    expect(type(buffer, "12", 4000)).toBeNull();
    expect(buffer.push({ key: "Enter", at: 9000, inEditable: false })).toBeNull();
    buffer.push({ key: "1", at: 9500, inEditable: false });
    buffer.push({ key: "v", at: 9510, inEditable: false, withModifier: true });
    expect(buffer.peek()).toBe("");
    for (const key of ["Shift", "Tab", "ArrowDown", " "]) buffer.push({ key, at: 9600, inEditable: false });
    expect(buffer.peek()).toBe("");
  });
});

describe("라벨 바코드(Code 128)", () => {
  it("숫자 값으로 SVG 와 PNG 를 만든다", async () => {
    const value = lotLabelValue(42);
    const svg = barcodeSvg(value);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("</svg>");
    expect(svg).toMatch(/<path /);
    // 값이 다르면 막대도 다르다
    expect(barcodeSvg(lotLabelValue(43))).not.toBe(svg);
    const png = await barcodePng(value);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.length).toBeGreaterThan(100);
  });

  it("숫자가 아닌 값은 거부한다", async () => {
    expect(() => barcodeSvg("LOT-1")).toThrow(/숫자만/);
    expect(() => barcodeSvg("")).toThrow(/숫자만/);
    expect(() => barcodePng("12 34")).toThrow(/숫자만/);
  });
});

describe("기초재고 붙여넣기 해석", () => {
  const items = [
    { id: 1, code: "FG-001", name: "[샘플] 제품 1" },
    { id: 2, code: "RM-001", name: "[샘플] 원재료 A" },
  ];
  const warehouses = [
    { id: 10, code: "WH-F", name: "[샘플] 냉동 창고" },
    { id: 11, code: "WH-C", name: "[샘플] 냉장 창고" },
  ];

  it("엑셀에서 복사한 줄(탭 구분)을 읽는다: 코드·이름, 천 단위 쉼표, 여러 날짜 표기, 제목 줄 건너뛰기", () => {
    const text = [
      "품목\t창고\t수량\t제조일자\t소비기한\t단가",
      "FG-001\tWH-F\t80\t2026-11-10\t\t9,500",
      "[샘플] 원재료 A\t[샘플] 냉장 창고\t1,250.5\t2026.11.21\t2027/2/19\t",
      "",
      "rm-001\twh-c\t3\r",
      "FG-001\tWH-F\t1\t20261120",
    ].join("\n");
    expect(parseOpeningPaste(text, items, warehouses)).toEqual({
      lines: [
        { itemId: 1, warehouseId: 10, qty: "80", manufacturedOn: "2026-11-10", expiresOn: "", unitCost: "9500" },
        { itemId: 2, warehouseId: 11, qty: "1250.5", manufacturedOn: "2026-11-21", expiresOn: "2027-02-19", unitCost: "" },
        { itemId: 2, warehouseId: 11, qty: "3", manufacturedOn: "", expiresOn: "", unitCost: "" },
        { itemId: 1, warehouseId: 10, qty: "1", manufacturedOn: "2026-11-20", expiresOn: "", unitCost: "" },
      ],
      errors: [],
    });
  });

  it("틀린 줄은 몇 번째 줄의 무엇이 틀렸는지 알려 주고 나머지 줄은 살린다", () => {
    const text = ["없는품목\tWH-F\t10", "FG-001\t없는창고\t-5\t2026-13-01\t어제\t천원", "FG-001 WH-F 10", "FG-001\tWH-F\t10"].join("\n");
    const result = parseOpeningPaste(text, items, warehouses);
    expect(result.lines).toEqual([{ itemId: 1, warehouseId: 10, qty: "10", manufacturedOn: "", expiresOn: "", unitCost: "" }]);
    expect(result.errors).toHaveLength(3);
    expect(result.errors[0]).toBe('1번째 줄: 품목 "없는품목" 을(를) 찾을 수 없습니다');
    expect(result.errors[1]).toMatch(/^2번째 줄: 창고 "없는창고".*수량 "-5".*제조일자 "2026-13-01".*소비기한 "어제".*단가 "천원"/);
    expect(result.errors[2]).toMatch(/^3번째 줄: 품목·창고·수량 세 칸이 필요합니다/);
  });

  it("날짜 표기를 YYYY-MM-DD 로 맞추고 없는 날짜는 거부한다", () => {
    expect(normalizeDate("2026-1-5")).toBe("2026-01-05");
    expect(normalizeDate("2026. 1. 5")).toBeNull();
    expect(normalizeDate("2026.01.05.")).toBe("2026-01-05");
    expect(normalizeDate("")).toBe("");
    expect(normalizeDate("2026-02-30")).toBeNull();
    expect(normalizeDate("11/10")).toBeNull();
  });
});

describe("소비기한 만료 판정(isExpiredOn)", () => {
  it("소비기한 당일까지는 쓸 수 있고 다음 날부터 만료다. 기한이 없으면 만료되지 않는다", () => {
    expect(isExpiredOn("2026-11-30", "2026-12-01")).toBe(true);
    expect(isExpiredOn("2026-12-01", "2026-12-01")).toBe(false);
    expect(isExpiredOn("2026-12-02", "2026-12-01")).toBe(false);
    expect(isExpiredOn(null, "2026-12-01")).toBe(false);
    expect(isExpiredOn("", "2026-12-01")).toBe(false);
  });

  it("기초재고 입력에서 자동 제안된 소비기한이 이미 지났는지 같은 규칙으로 판정한다", () => {
    // 소비기한 기준 7일인 품목을 2026-11-20 제조로 넣으면 11-27 이 기한이라 12-01 에는 이미 지났다.
    expect(isExpiredOn(suggestExpiresOn("2026-11-20", 7), "2026-12-01")).toBe(true);
    expect(isExpiredOn(suggestExpiresOn("2026-11-24", 7), "2026-12-01")).toBe(false);
    expect(isExpiredOn(suggestExpiresOn(null, 7), "2026-12-01")).toBe(false);
  });
});
