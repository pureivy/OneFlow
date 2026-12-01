import { describe, expect, it } from "vitest";
import type { StatementSnapshot } from "@/db/schema";
import { MISSING_SUPPLIER_TEXT, renderTradingStatementPdf } from "@/pdf/TradingStatement";
import { pdfText, squash } from "./pdf-text";

/** 거래명세서 PDF: 스냅샷의 글자·금액이 그대로 찍히고, 비어 있는 공급자 정보는 "[샘플] 미등록"으로 나온다. */
const snapshot: StatementSnapshot = {
  supplier: { name: "[샘플] 우리 회사", bizRegNo: null, ceoName: null, address: null, phone: null },
  customer: { partnerId: 1, name: "[샘플] 거래처 A", bizRegNo: null, ceoName: null, address: null },
  issuedOn: "2026-12-01",
  shipmentNo: "SH-2612-0001",
  orderNo: "SO-2612-0001",
  currency: "KRW",
  lines: [{ itemCode: "FG-001", itemName: "[샘플] 제품 1", spec: null, unit: "박스", qty: "200.000", unitPrice: "30000.00", supplyAmount: "6000000.00", vatAmount: "600000.00" }],
  supplyAmount: "6000000.00",
  vatAmount: "600000.00",
  totalAmount: "6600000.00",
};

describe("거래명세서 PDF", () => {
  it("스냅샷의 번호·거래처·품목·금액이 한글 그대로 추출된다", async () => {
    const pdf = await renderTradingStatementPdf("TS-2612-0001", snapshot);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const text = squash(await pdfText(new Uint8Array(pdf)));
    for (const expected of ["거래명세서", "TS-2612-0001", "SH-2612-0001", "SO-2612-0001", "2026-12-01", "[샘플] 우리 회사", "[샘플] 거래처 A", "[샘플] 제품 1", "30,000", "6,000,000", "600,000", "6,600,000", "KRW"]) {
      expect(text, expected).toContain(squash(expected));
    }
    // 공급자의 사업자번호·대표자·주소·전화가 비어 있으면 지어내지 않고 "[샘플] 미등록"이라고 찍는다.
    expect(text.split(squash(MISSING_SUPPLIER_TEXT)).length - 1).toBe(4);
    expect(text).not.toContain(squash("금액 없이 발행"));
  });

  it("등록된 공급자 정보는 그대로 찍히고, 금액 0 명세서(교환·샘플)는 그 사실을 적는다", async () => {
    const pdf = await renderTradingStatementPdf("TS-2612-0002", {
      ...snapshot,
      supplier: { name: "[샘플] 우리 회사", bizRegNo: "[샘플] 000-00-00000", ceoName: "[샘플] 대표", address: "[샘플] 주소", phone: "[샘플] 전화" },
      orderNo: null,
      lines: [{ ...snapshot.lines[0], qty: "3.000", unitPrice: "0.00", supplyAmount: "0.00", vatAmount: "0.00" }],
      supplyAmount: "0.00",
      vatAmount: "0.00",
      totalAmount: "0.00",
    });
    const text = squash(await pdfText(new Uint8Array(pdf)));
    expect(text).not.toContain(squash(MISSING_SUPPLIER_TEXT));
    expect(text).toContain(squash("[샘플] 000-00-00000"));
    expect(text).toContain(squash("교환·샘플 출고라 금액 없이 발행한 명세서입니다."));
    expect(text).not.toContain(squash("발주 번호"));
  });
});
