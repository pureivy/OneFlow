import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { PayrollSlipItem } from "@/db/schema";
import { formatAmount } from "@/lib/decimal";
import { PDF_FONT_FAMILY, registerPdfFonts } from "./fonts";

/**
 * 급여명세서 PDF(M14). 확정 때 얼려 둔 명세 줄을 그대로 그린다(조회·권한은 Route Handler — `server-only`·`next/*`를 쓰지 않는다).
 * 시스템은 금액을 계산하지 않는다: 항목·금액·계산방법은 입력된 그대로이고, 근로일수·시간은 확정 때 얼린 월 근태 요약이다.
 * 법정 기재사항을 모두 담았는지는 확인하지 않았다(노무사 확인 대상 — docs/known-limits.md).
 */
export type PayslipData = {
  companyName: string;
  /** "YYYY-MM" */
  month: string;
  payOn: string | null;
  employeeNo: string;
  employeeName: string;
  departmentName: string | null;
  jobTitle: string | null;
  items: readonly PayrollSlipItem[];
  gross: string;
  deduction: string;
  net: string;
  /** 확정 때의 근태 요약에서 뽑은 줄(이름, 값). 근태 요약이 없으면 빈 배열 */
  attendance: readonly (readonly [string, string])[];
};

const INK = "#111827";
const MUTED = "#6b7280";
const LINE = "#9ca3af";
const SOFT = "#f3f4f6";
const cellText = { fontSize: 9.5, lineHeight: 1.4 } as const;

const styles = StyleSheet.create({
  page: { fontFamily: PDF_FONT_FAMILY, fontSize: 10, color: INK, paddingTop: 44, paddingBottom: 56, paddingHorizontal: 40 },
  title: { fontSize: 20, fontWeight: 700, textAlign: "center", letterSpacing: 4 },
  sub: { fontSize: 10, color: MUTED, textAlign: "center", marginTop: 6 },
  info: { flexDirection: "row", flexWrap: "wrap", borderWidth: 1, borderColor: LINE, marginTop: 14 },
  infoCell: { width: "50%", flexDirection: "row", borderBottomWidth: 1, borderBottomColor: "#e5e7eb" },
  infoLabel: { ...cellText, width: "32%", color: MUTED, paddingVertical: 4, paddingHorizontal: 6, backgroundColor: SOFT },
  infoValue: { ...cellText, width: "68%", paddingVertical: 4, paddingHorizontal: 6 },
  sectionTitle: { fontSize: 11, fontWeight: 700, marginTop: 14, marginBottom: 4 },
  table: { borderTopWidth: 1, borderTopColor: LINE },
  headRow: { flexDirection: "row", backgroundColor: SOFT, borderBottomWidth: 1, borderBottomColor: LINE },
  row: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: "#e5e7eb" },
  sumRow: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: LINE, backgroundColor: SOFT },
  headCell: { ...cellText, fontWeight: 700, paddingVertical: 5, paddingHorizontal: 5 },
  cell: { ...cellText, paddingVertical: 5, paddingHorizontal: 5 },
  total: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderWidth: 1, borderColor: LINE, marginTop: 14, paddingVertical: 8, paddingHorizontal: 10, backgroundColor: SOFT },
  totalLabel: { fontSize: 11, fontWeight: 700 },
  totalValue: { fontSize: 14, fontWeight: 700 },
  note: { fontSize: 9, lineHeight: 1.5, color: MUTED, marginTop: 12 },
  pageNumber: { position: "absolute", bottom: 26, left: 0, right: 0, textAlign: "center", fontSize: 9, color: MUTED },
});

const WIDTHS = { label: "30%", amount: "22%", basis: "48%" } as const;

function Info({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoCell}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

function ItemTable({ title, items, totalLabel, total }: { title: string; items: readonly PayrollSlipItem[]; totalLabel: string; total: string }) {
  return (
    <>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.table}>
        <View style={styles.headRow} wrap={false}>
          <Text style={[styles.headCell, { width: WIDTHS.label }]}>항목</Text>
          <Text style={[styles.headCell, { width: WIDTHS.amount, textAlign: "right" }]}>금액(원)</Text>
          <Text style={[styles.headCell, { width: WIDTHS.basis }]}>계산방법</Text>
        </View>
        {items.map((item, index) => (
          <View key={index} style={styles.row} wrap={false}>
            <Text style={[styles.cell, { width: WIDTHS.label }]}>{item.label}</Text>
            <Text style={[styles.cell, { width: WIDTHS.amount, textAlign: "right" }]}>{formatAmount(item.amount)}</Text>
            <Text style={[styles.cell, { width: WIDTHS.basis }]}>{item.basis ?? ""}</Text>
          </View>
        ))}
        <View style={styles.sumRow} wrap={false}>
          <Text style={[styles.headCell, { width: WIDTHS.label }]}>{totalLabel}</Text>
          <Text style={[styles.headCell, { width: WIDTHS.amount, textAlign: "right" }]}>{formatAmount(total)}</Text>
          <Text style={[styles.headCell, { width: WIDTHS.basis }]}> </Text>
        </View>
      </View>
    </>
  );
}

export function PayslipDocument({ data }: { data: PayslipData }) {
  const [year, month] = [data.month.slice(0, 4), String(Number(data.month.slice(5, 7)))];
  const pay = data.items.filter((i) => i.kind === "pay");
  const deduction = data.items.filter((i) => i.kind === "deduction");
  return (
    <Document title={`급여명세서 ${data.month}`} language="ko">
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>급여명세서</Text>
        <Text style={styles.sub}>{year}년 {month}월분 · {data.companyName}</Text>
        <View style={styles.info}>
          <Info label="사번" value={data.employeeNo} />
          <Info label="이름" value={data.employeeName} />
          <Info label="부서" value={data.departmentName ?? "-"} />
          <Info label="직위" value={data.jobTitle ?? "-"} />
          <Info label="지급 월" value={`${year}년 ${month}월`} />
          <Info label="지급일" value={data.payOn ?? "-"} />
        </View>
        <ItemTable title="지급" items={pay} totalLabel="지급 합계" total={data.gross} />
        <ItemTable title="공제" items={deduction} totalLabel="공제 합계" total={data.deduction} />
        <View style={styles.total} wrap={false}>
          <Text style={styles.totalLabel}>실지급액(지급 합계 − 공제 합계)</Text>
          <Text style={styles.totalValue}>{formatAmount(data.net)} 원</Text>
        </View>
        {data.attendance.length > 0 ? (
          <>
            <Text style={styles.sectionTitle}>근로일수·시간</Text>
            <View style={styles.info}>
              {data.attendance.map(([label, value]) => (
                <Info key={label} label={label} value={value} />
              ))}
            </View>
          </>
        ) : null}
        <Text style={styles.note}>항목과 금액은 급여 담당자가 입력한 그대로이며 이 프로그램이 계산한 값이 아닙니다. 내용에 대한 문의는 급여 담당자에게 해 주세요.</Text>
        <Text style={styles.pageNumber} fixed render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
      </Page>
    </Document>
  );
}

/** 급여명세서를 PDF 바이트로 렌더한다(Route Handler 와 통합 테스트가 같이 쓴다). */
export async function renderPayslipPdf(data: PayslipData): Promise<Buffer> {
  registerPdfFonts();
  return renderToBuffer(<PayslipDocument data={data} />);
}
