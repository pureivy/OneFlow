import { describe, expect, it } from "vitest";
import { renderPayslipPdf, type PayslipData } from "@/pdf/Payslip";
import { pdfText, squash } from "./pdf-text";

/** 급여명세서 PDF: 회사명·사번·이름·지급월·지급일·항목별 금액·계산방법·근로일수·시간·합계가 한글 그대로 찍힌다. 금액은 테스트용 숫자다. */
const data: PayslipData = {
  companyName: "[샘플] 우리 회사",
  month: "2026-11",
  payOn: "2026-12-10",
  employeeNo: "S2002",
  employeeName: "[샘플] 생산 담당",
  departmentName: "[샘플] 생산팀",
  jobTitle: "[샘플] 사원",
  items: [
    { kind: "pay", label: "[테스트] 지급 항목 가", amount: "3000000.00", basis: "[테스트] 계산방법 글" },
    { kind: "pay", label: "[테스트] 지급 항목 나", amount: "123456.00", basis: null },
    { kind: "deduction", label: "[테스트] 공제 항목 가", amount: "320000.00", basis: null },
  ],
  gross: "3123456.00",
  deduction: "320000.00",
  net: "2803456.00",
  attendance: [["근로일수", "20일"], ["실근로 시간", "160:05"], ["연장 근로", "1:30"]],
};

describe("급여명세서 PDF", () => {
  it("명세의 글자와 금액이 그대로 추출된다", async () => {
    const pdf = await renderPayslipPdf(data);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const text = squash(await pdfText(new Uint8Array(pdf)));
    for (const expected of ["급여명세서", "2026년 11월분", "[샘플] 우리 회사", "S2002", "[샘플] 생산 담당", "[샘플] 생산팀", "2026-12-10", "[테스트] 지급 항목 가", "3,000,000", "[테스트] 계산방법 글", "123,456", "[테스트] 공제 항목 가", "320,000", "지급 합계", "3,123,456", "공제 합계", "실지급액", "2,803,456", "근로일수", "20일", "실근로 시간", "160:05", "연장 근로", "1:30"]) {
      expect(text, expected).toContain(squash(expected));
    }
  });

  it("근태 요약·지급일이 없어도 렌더된다", async () => {
    const pdf = await renderPayslipPdf({ ...data, payOn: null, departmentName: null, jobTitle: null, attendance: [] });
    const text = squash(await pdfText(new Uint8Array(pdf)));
    expect(text).toContain(squash("실지급액"));
    expect(text).not.toContain(squash("근로일수·시간"));
  });
});
