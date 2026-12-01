import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { StatementSnapshot } from "@/db/schema";
import { formatAmount, formatQty } from "@/lib/decimal";
import { PDF_FONT_FAMILY, registerPdfFonts } from "./fonts";

/**
 * 거래명세서 PDF. 출고 확정 때 얼려 둔 스냅샷(StatementSnapshot)을 그대로 그린다(조회·권한은 Route Handler).
 * 공급자 정보(사업자번호·대표자·주소·전화)가 비어 있으면 그 칸에 "[샘플] 미등록"이라고 찍는다 — 지어낸 값을 넣지 않는다.
 */
export const MISSING_SUPPLIER_TEXT = "[샘플] 미등록";

const INK = "#111827";
const MUTED = "#6b7280";
const LINE = "#9ca3af";
const SOFT = "#f3f4f6";
const cellText = { fontSize: 9.5, lineHeight: 1.4 } as const;

const styles = StyleSheet.create({
  page: { fontFamily: PDF_FONT_FAMILY, fontSize: 10, color: INK, paddingTop: 44, paddingBottom: 56, paddingHorizontal: 40 },
  title: { fontSize: 22, fontWeight: 700, textAlign: "center", letterSpacing: 6 },
  meta: { flexDirection: "row", justifyContent: "space-between", marginTop: 14, marginBottom: 8 },
  metaText: { fontSize: 9.5, color: MUTED },
  parties: { flexDirection: "row", borderWidth: 1, borderColor: LINE },
  party: { width: "50%" },
  partyRight: { width: "50%", borderLeftWidth: 1, borderLeftColor: LINE },
  partyHead: { ...cellText, fontWeight: 700, backgroundColor: SOFT, paddingVertical: 4, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: LINE },
  partyRow: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: "#e5e7eb" },
  partyLabel: { ...cellText, width: "30%", color: MUTED, paddingVertical: 4, paddingHorizontal: 6 },
  partyValue: { ...cellText, width: "70%", paddingVertical: 4, paddingHorizontal: 6 },
  total: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderWidth: 1, borderColor: LINE, marginTop: 10, paddingVertical: 8, paddingHorizontal: 10, backgroundColor: SOFT },
  totalLabel: { fontSize: 11, fontWeight: 700 },
  totalValue: { fontSize: 14, fontWeight: 700 },
  table: { marginTop: 10, borderTopWidth: 1, borderTopColor: LINE },
  headRow: { flexDirection: "row", backgroundColor: SOFT, borderBottomWidth: 1, borderBottomColor: LINE },
  row: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: "#e5e7eb" },
  sumRow: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: LINE, backgroundColor: SOFT },
  headCell: { ...cellText, fontWeight: 700, paddingVertical: 5, paddingHorizontal: 5 },
  cell: { ...cellText, paddingVertical: 5, paddingHorizontal: 5 },
  note: { fontSize: 9, lineHeight: 1.5, color: MUTED, marginTop: 10 },
  pageNumber: { position: "absolute", bottom: 26, left: 0, right: 0, textAlign: "center", fontSize: 9, color: MUTED },
});

const COLUMNS = [
  { key: "no", label: "No", width: "6%", align: "left" },
  { key: "name", label: "품목", width: "34%", align: "left" },
  { key: "qty", label: "수량", width: "13%", align: "right" },
  { key: "unit", label: "단위", width: "8%", align: "left" },
  { key: "price", label: "단가", width: "13%", align: "right" },
  { key: "supply", label: "공급가액", width: "14%", align: "right" },
  { key: "vat", label: "세액", width: "12%", align: "right" },
] as const;

function PartyRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.partyRow}>
      <Text style={styles.partyLabel}>{label}</Text>
      <Text style={styles.partyValue}>{value}</Text>
    </View>
  );
}

export function TradingStatementDocument({ statementNo, snapshot }: { statementNo: string; snapshot: StatementSnapshot }) {
  const supplier = (value: string | null) => (value && value.trim() !== "" ? value : MISSING_SUPPLIER_TEXT);
  const customer = (value: string | null) => (value && value.trim() !== "" ? value : "-");
  const money = (value: string) => formatAmount(value);
  const free = Number(snapshot.totalAmount) === 0;
  return (
    <Document title={`거래명세서 ${statementNo}`} language="ko">
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>거래명세서</Text>
        <View style={styles.meta}>
          <Text style={styles.metaText}>명세서 번호 {statementNo} · 출고 번호 {snapshot.shipmentNo}{snapshot.orderNo ? ` · 발주 번호 ${snapshot.orderNo}` : ""}</Text>
          <Text style={styles.metaText}>거래일 {snapshot.issuedOn}</Text>
        </View>
        <View style={styles.parties}>
          <View style={styles.party}>
            <Text style={styles.partyHead}>공급자</Text>
            <PartyRow label="상호" value={snapshot.supplier.name} />
            <PartyRow label="사업자번호" value={supplier(snapshot.supplier.bizRegNo)} />
            <PartyRow label="대표자" value={supplier(snapshot.supplier.ceoName)} />
            <PartyRow label="주소" value={supplier(snapshot.supplier.address)} />
            <PartyRow label="전화" value={supplier(snapshot.supplier.phone)} />
          </View>
          <View style={styles.partyRight}>
            <Text style={styles.partyHead}>공급받는자</Text>
            <PartyRow label="상호" value={snapshot.customer.name} />
            <PartyRow label="사업자번호" value={customer(snapshot.customer.bizRegNo)} />
            <PartyRow label="대표자" value={customer(snapshot.customer.ceoName)} />
            <PartyRow label="주소" value={customer(snapshot.customer.address)} />
          </View>
        </View>
        <View style={styles.total}>
          <Text style={styles.totalLabel}>합계 금액(공급가액 + 세액)</Text>
          <Text style={styles.totalValue}>{money(snapshot.totalAmount)} {snapshot.currency}</Text>
        </View>
        <View style={styles.table}>
          <View style={styles.headRow} wrap={false}>
            {COLUMNS.map((c) => (
              <Text key={c.key} style={[styles.headCell, { width: c.width, textAlign: c.align }]}>{c.label}</Text>
            ))}
          </View>
          {snapshot.lines.map((line, index) => {
            const values: Record<(typeof COLUMNS)[number]["key"], string> = {
              no: String(index + 1),
              name: line.spec ? `${line.itemName} (${line.spec})` : line.itemName,
              qty: formatQty(line.qty),
              unit: line.unit,
              price: money(line.unitPrice),
              supply: money(line.supplyAmount),
              vat: money(line.vatAmount),
            };
            return (
              <View key={index} style={styles.row} wrap={false}>
                {COLUMNS.map((c) => (
                  <Text key={c.key} style={[styles.cell, { width: c.width, textAlign: c.align }]}>{values[c.key]}</Text>
                ))}
              </View>
            );
          })}
          <View style={styles.sumRow} wrap={false}>
            <Text style={[styles.headCell, { width: "74%" }]}>합계</Text>
            <Text style={[styles.headCell, { width: "14%", textAlign: "right" }]}>{money(snapshot.supplyAmount)}</Text>
            <Text style={[styles.headCell, { width: "12%", textAlign: "right" }]}>{money(snapshot.vatAmount)}</Text>
          </View>
        </View>
        {free ? <Text style={styles.note}>교환·샘플 출고라 금액 없이 발행한 명세서입니다.</Text> : null}
        <Text style={styles.pageNumber} fixed render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
      </Page>
    </Document>
  );
}

/** 거래명세서를 PDF 바이트로 렌더한다(Route Handler 와 통합 테스트가 같이 쓴다). */
export async function renderTradingStatementPdf(statementNo: string, snapshot: StatementSnapshot): Promise<Buffer> {
  registerPdfFonts();
  return renderToBuffer(<TradingStatementDocument statementNo={statementNo} snapshot={snapshot} />);
}
