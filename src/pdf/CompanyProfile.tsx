import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { BrochureData, BrochureImageRef, BrochureImages } from "@/modules/company/brochure";
import { PDF_FONT_FAMILY, registerPdfFonts } from "./fonts";

/**
 * 회사소개서 PDF. 데이터(BrochureData)와 그림 바이트를 인자로 받아 그리기만 한다.
 * 조회·권한은 여기서 하지 않는다(modules/company/brochure.ts 의 getBrochureData, Route Handler).
 *
 * - 내용이 없는 구역은 제목까지 통째로 생략한다.
 * - 표의 한 줄, 제품 한 건은 쪽 경계에서 쪼개지지 않는다(wrap={false}). 긴 본문 문단은 쪽을 넘어 이어진다.
 * - 쪽 아래에는 쪽 번호만 찍는다.
 */
const INK = "#111827";
const MUTED = "#6b7280";
const LINE = "#d1d5db";
const ACCENT = "#1d4ed8";
const SOFT = "#f3f4f6";

const FONT_SIZE = 10.5;
// lineHeight 는 같은 스타일 객체의 fontSize 에 곱해진다(없으면 기본값 18 기준). 그래서 둘을 항상 같이 적는다.
const body = { fontSize: FONT_SIZE, lineHeight: 1.65 } as const;
const cellText = { fontSize: 9.5, lineHeight: 1.45 } as const;

const styles = StyleSheet.create({
  page: { fontFamily: PDF_FONT_FAMILY, fontSize: FONT_SIZE, color: INK, paddingTop: 48, paddingBottom: 60, paddingHorizontal: 50 },
  header: { flexDirection: "row", alignItems: "center", borderBottomWidth: 2, borderBottomColor: ACCENT, paddingBottom: 14, marginBottom: 6 },
  logo: { width: 72, height: 48, objectFit: "contain", marginRight: 14 },
  headerText: { flex: 1 },
  docLabel: { fontSize: 9, color: ACCENT, fontWeight: 700, marginBottom: 3 },
  companyName: { fontSize: 22, fontWeight: 700 },
  nameEn: { fontSize: 10, color: MUTED, marginTop: 3 },
  businessType: { fontSize: 10.5, marginTop: 4 },
  asOf: { fontSize: 8.5, color: MUTED, textAlign: "right", marginBottom: 4 },
  section: { marginTop: 16 },
  sectionTitle: { fontSize: 13, fontWeight: 700, borderLeftWidth: 3, borderLeftColor: ACCENT, paddingLeft: 7, marginBottom: 8 },
  paragraph: { ...body, textAlign: "justify" },
  table: { borderTopWidth: 1, borderTopColor: LINE },
  row: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: LINE },
  headRow: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: LINE, backgroundColor: SOFT },
  cell: { ...cellText, paddingVertical: 5, paddingHorizontal: 6 },
  headCell: { ...cellText, paddingVertical: 5, paddingHorizontal: 6, fontWeight: 700, color: "#374151" },
  overviewLabel: { ...cellText, width: "24%", paddingVertical: 5, paddingHorizontal: 6, backgroundColor: SOFT, fontWeight: 700, color: "#374151" },
  overviewValue: { ...cellText, width: "76%", paddingVertical: 5, paddingHorizontal: 8 },
  strong: { fontWeight: 700 },
  sub: { fontSize: 9, lineHeight: 1.45, color: MUTED, marginTop: 2 },
  historyRow: { flexDirection: "row", paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: LINE },
  historyPeriod: { ...cellText, width: "20%", fontWeight: 700, color: ACCENT, paddingRight: 6 },
  historyBody: { width: "80%" },
  historyTitle: { ...cellText },
  product: { flexDirection: "row", paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: LINE },
  productPhoto: { width: 120, height: 90, objectFit: "cover", marginRight: 12, borderRadius: 3 },
  productBody: { flex: 1 },
  productName: { fontSize: 11.5, fontWeight: 700 },
  productText: { ...body, marginTop: 4 },
  partnerGroup: { flexDirection: "row", paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: LINE },
  partnerRegion: { ...cellText, width: "16%", fontWeight: 700, color: "#374151" },
  partnerNames: { ...cellText, width: "84%" },
  pageNumber: { position: "absolute", bottom: 26, left: 0, right: 0, textAlign: "center", fontSize: 9, color: MUTED },
});

type Column<T> = { label: string; width: string; value: (row: T) => string | null; align?: "left" | "right" };

function DataTable<T>({ columns, rows }: { columns: Column<T>[]; rows: T[] }) {
  return (
    <View style={styles.table}>
      <View style={styles.headRow} wrap={false}>
        {columns.map((column) => (
          <Text key={column.label} style={[styles.headCell, { width: column.width, textAlign: column.align ?? "left" }]}>
            {column.label}
          </Text>
        ))}
      </View>
      {rows.map((row, index) => (
        <View key={index} style={styles.row} wrap={false}>
          {columns.map((column) => (
            <Text key={column.label} style={[styles.cell, { width: column.width, textAlign: column.align ?? "left" }]}>
              {column.value(row) ?? ""}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

/** 값이 하나도 없는 열은 뺀 뒤 남은 열의 폭을 비율대로 다시 나눈다. */
function visibleColumns<T>(columns: (Column<T> & { weight: number })[], rows: T[]): Column<T>[] {
  const kept = columns.filter((column) => rows.some((row) => (column.value(row) ?? "").trim() !== ""));
  const total = kept.reduce((sum, column) => sum + column.weight, 0);
  return kept.map((column) => ({ ...column, width: `${((column.weight / total) * 100).toFixed(2)}%` }));
}

function col<T>(label: string, weight: number, value: (row: T) => string | null, align?: "left" | "right"): Column<T> & { weight: number } {
  return { label, weight, width: "0%", value, align };
}

/** 구역 제목 아래에 이만큼(pt)의 자리가 없으면 제목을 다음 쪽으로 넘긴다. */
const TITLE_KEEP = 72;
const TITLE_HEIGHT = 26;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      {/*
        제목만 쪽 끝에 홀로 남지 않게 한다. minPresenceAhead 는 듣지 않았다(렌더해 확인).
        제목 칸을 쪼개지지 않는 높이 TITLE_KEEP 짜리로 만들고 음수 여백으로 다음 내용을 끌어올린다.
        남은 자리가 TITLE_KEEP 보다 작으면 제목이 다음 쪽으로 넘어간다.
      */}
      <View wrap={false} style={{ height: TITLE_KEEP, marginBottom: TITLE_HEIGHT - TITLE_KEEP }}>
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

function imageSource(ref: BrochureImageRef | null, images: BrochureImages) {
  const image = ref ? images[ref.storageKey] : undefined;
  return image ? { data: image.data, format: image.format } : null;
}

function hasText(value: string | null): value is string {
  return value !== null && value.trim() !== "";
}

export function CompanyProfileDocument({ data, images }: { data: BrochureData; images: BrochureImages }) {
  const logo = imageSource(data.logo, images);
  const certColumns = visibleColumns<BrochureData["certifications"][number]>(
    [
      col("인증명", 26, (r) => r.name),
      col("분류", 12, (r) => r.category),
      col("인증번호", 16, (r) => r.certNo),
      col("인증기관", 16, (r) => r.issuer),
      // issued_on(화면의 "취득일") ~ expires_on 이다. 증서의 유효기간 시작일은 이 날짜와 다를 수 있어 "유효기간"이라 부르지 않고, 화면의 입력란 이름을 그대로 쓴다
      col("취득일 ~ 만료일", 20, (r) => r.period),
      col("인증 범위", 22, (r) => r.scope),
    ],
    data.certifications,
  );
  const orgColumns = visibleColumns<BrochureData["organization"][number]>(
    [
      col("부서", 24, (r) => r.department),
      col("직무", 30, (r) => r.position),
      col("구분", 12, (r) => r.role),
      col("담당자", 18, (r) => r.holder),
      col("직위", 16, (r) => r.jobTitle),
    ],
    data.organization,
  );
  const ipColumns = visibleColumns<BrochureData["intellectualProperties"][number]>(
    [
      col("구분", 10, (r) => r.type),
      col("명칭", 34, (r) => r.title),
      col("번호", 18, (r) => r.number),
      col("국가", 10, (r) => r.country),
      col("상태", 9, (r) => r.status),
      col("일자", 14, (r) => r.date),
    ],
    data.intellectualProperties,
  );
  const exhibitionColumns = visibleColumns<BrochureData["exhibitions"][number]>(
    [
      col("전시회", 30, (r) => r.name),
      col("장소", 18, (r) => r.place),
      col("기간", 22, (r) => r.period),
      col("참가 결과", 30, (r) => r.resultSummary),
    ],
    data.exhibitions,
  );
  const exportColumns = visibleColumns<BrochureData["exports"][number]>(
    [
      col("기간", 14, (r) => r.period),
      col("국가", 14, (r) => r.country),
      col("품목", 28, (r) => r.product),
      col("거래처", 22, (r) => r.partner),
      ...(data.showExportAmount ? [col<BrochureData["exports"][number]>("금액", 30, (r) => r.amount, "right")] : []),
    ],
    data.exports,
  );

  return (
    <Document title={`${data.companyName} 회사소개서`} language="ko">
      <Page size="A4" style={styles.page}>
        <Text style={styles.asOf}>작성 기준일 {data.asOf.replaceAll("-", ". ")}</Text>
        <View style={styles.header}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- @react-pdf 의 Image 는 alt 가 없다 */}
          {logo ? <Image src={logo} style={styles.logo} /> : null}
          <View style={styles.headerText}>
            <Text style={styles.docLabel}>회사소개서</Text>
            <Text style={styles.companyName}>{data.companyName}</Text>
            {hasText(data.nameEn) ? <Text style={styles.nameEn}>{data.nameEn}</Text> : null}
            {hasText(data.businessType) ? <Text style={styles.businessType}>{data.businessType}</Text> : null}
          </View>
        </View>

        {data.overview.length > 0 ? (
          <Section title="회사 개요">
            <View style={styles.table}>
              {data.overview.map((row) => (
                <View key={row.label} style={styles.row} wrap={false}>
                  <Text style={styles.overviewLabel}>{row.label}</Text>
                  <Text style={styles.overviewValue}>{row.value}</Text>
                </View>
              ))}
            </View>
          </Section>
        ) : null}

        {hasText(data.businessSummary) ? (
          <Section title="사업 소개">
            {data.businessSummary.split(/\n+/).map((paragraph, index) => (
              <Text key={index} style={[styles.paragraph, { marginBottom: 6 }]}>
                {paragraph}
              </Text>
            ))}
          </Section>
        ) : null}

        {hasText(data.vision) ? (
          <Section title="비전">
            {data.vision.split(/\n+/).map((paragraph, index) => (
              <Text key={index} style={[styles.paragraph, { marginBottom: 6 }]}>
                {paragraph}
              </Text>
            ))}
          </Section>
        ) : null}

        {data.history.length > 0 ? (
          <Section title="연혁">
            <View style={styles.table}>
              {data.history.map((row, index) => (
                <View key={index} style={styles.historyRow} wrap={false}>
                  <Text style={styles.historyPeriod}>{row.period}</Text>
                  <View style={styles.historyBody}>
                    <Text style={styles.historyTitle}>{row.title}</Text>
                    {hasText(row.description) ? <Text style={styles.sub}>{row.description}</Text> : null}
                  </View>
                </View>
              ))}
            </View>
          </Section>
        ) : null}

        {data.certifications.length > 0 ? (
          <Section title="인증 현황">
            <DataTable columns={certColumns} rows={data.certifications} />
          </Section>
        ) : null}

        {data.intellectualProperties.length > 0 ? (
          <Section title="특허·상표">
            <DataTable columns={ipColumns} rows={data.intellectualProperties} />
          </Section>
        ) : null}

        {data.exhibitions.length > 0 ? (
          <Section title="전시회 참가">
            <DataTable columns={exhibitionColumns} rows={data.exhibitions} />
          </Section>
        ) : null}

        {data.exports.length > 0 ? (
          <Section title="수출 실적">
            <DataTable columns={exportColumns} rows={data.exports} />
          </Section>
        ) : null}

        {data.products.length > 0 ? (
          <Section title="제품 소개">
            <View style={styles.table}>
              {data.products.map((product, index) => {
                const photo = imageSource(product.photo, images);
                return (
                  <View key={index} style={styles.product} wrap={false}>
                    {/* eslint-disable-next-line jsx-a11y/alt-text -- @react-pdf 의 Image 는 alt 가 없다 */}
                    {photo ? <Image src={photo} style={styles.productPhoto} /> : null}
                    <View style={styles.productBody}>
                      <Text style={styles.productName}>{product.name}</Text>
                      {hasText(product.spec) ? <Text style={styles.sub}>{product.spec}</Text> : null}
                      {hasText(product.text) ? <Text style={styles.productText}>{product.text}</Text> : null}
                    </View>
                  </View>
                );
              })}
            </View>
          </Section>
        ) : null}

        {data.partners.length > 0 ? (
          <Section title="주요 거래처">
            <View style={styles.table}>
              {data.partners.map((group) => (
                <View key={group.region} style={styles.partnerGroup} wrap={false}>
                  <Text style={styles.partnerRegion}>{group.region}</Text>
                  <Text style={styles.partnerNames}>{group.names.join(",  ")}</Text>
                </View>
              ))}
            </View>
          </Section>
        ) : null}

        {data.organization.length > 0 ? (
          <Section title="조직 및 부서별 담당자">
            <DataTable columns={orgColumns} rows={data.organization} />
          </Section>
        ) : null}

        <Text style={styles.pageNumber} fixed render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
      </Page>
    </Document>
  );
}

/** 회사소개서를 PDF 바이트로 렌더한다(Route Handler 와 통합 테스트가 같이 쓴다). */
export async function renderCompanyProfilePdf(data: BrochureData, images: BrochureImages = {}): Promise<Buffer> {
  registerPdfFonts();
  return renderToBuffer(<CompanyProfileDocument data={data} images={images} />);
}
