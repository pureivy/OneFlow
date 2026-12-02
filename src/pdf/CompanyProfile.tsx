import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { BrochureData, BrochureImageRef, BrochureImages, BrochureProduct } from "@/modules/company/brochure";
import { PDF_FONT_FAMILY, registerPdfFonts } from "./fonts";

/**
 * 회사소개서 PDF. 데이터(BrochureData)와 그림 바이트를 인자로 받아 그리기만 한다.
 * 조회·권한은 여기서 하지 않는다(modules/company/brochure.ts 의 getBrochureData, Route Handler).
 *
 * - 내용이 없는 구역은 제목까지 통째로 생략한다.
 * - 표의 한 줄, 제품 한 건은 쪽 경계에서 쪼개지지 않는다(wrap={false}). 긴 본문 문단은 쪽을 넘어 이어진다.
 * - 표(DataTable)가 쪽을 넘으면 머리글 줄이 이어지는 쪽의 맨 위에 다시 찍힌다(머리글 줄의 fixed).
 * - 제품 소개는 분류별 묶음마다 소제목을 찍는다(분류가 하나도 없으면 소제목 없이 한 묶음).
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

/** 분류 소제목과 그 아래 첫 제품의 위 선 사이의 틈 */
const GROUP_TITLE_GAP = 4;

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
  // 표의 위 선은 표(View)가 아니라 머리글 줄에 둔다 — 이어지는 쪽에 다시 찍히는 머리글에도 위 선이 생긴다
  headRow: { flexDirection: "row", borderTopWidth: 1, borderTopColor: LINE, borderBottomWidth: 1, borderBottomColor: LINE, backgroundColor: SOFT },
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
  productFirst: { borderTopWidth: 1, borderTopColor: LINE },
  productGroup: { marginTop: 12 },
  groupTitle: { fontSize: 11, lineHeight: 1.3, fontWeight: 700, backgroundColor: SOFT, paddingVertical: 4, paddingHorizontal: 7, marginBottom: GROUP_TITLE_GAP },
  partnerGroup: { flexDirection: "row", paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: LINE },
  partnerRegion: { ...cellText, width: "16%", fontWeight: 700, color: "#374151" },
  partnerNames: { ...cellText, width: "84%" },
  pageNumber: { position: "absolute", bottom: 26, left: 0, right: 0, textAlign: "center", fontSize: 9, color: MUTED },
});

type Column<T> = { label: string; width: string; value: (row: T) => string | null; align?: "left" | "right" };

/**
 * 머리글 줄의 `fixed`: 쪽 경계에서 표(이 View)가 둘로 나뉠 때 react-pdf 가 fixed 인 자식을 양쪽에 모두 넣는다.
 * 그래서 머리글은 표가 걸친 쪽마다 맨 위에 한 번씩 찍히고, 표가 끝난 뒤의 쪽에는 찍히지 않는다(렌더해 확인).
 * 머리글만 쪽 끝에 남고 첫 줄이 다음 쪽으로 넘어가면 머리글이 두 쪽에 다 찍히므로, 구역 제목의 자리 확보(tableKeep)에
 * 머리글과 첫 줄의 높이를 넣어 제목·머리글·첫 줄이 함께 넘어가게 한다.
 */
function DataTable<T>({ columns, rows }: { columns: Column<T>[]; rows: T[] }) {
  return (
    <View>
      <View style={styles.headRow} wrap={false} fixed>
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
/** 본문 칸의 폭(A4 595.28 − 좌우 여백 100) */
const CONTENT_WIDTH = 495;

/**
 * 글이 폭 width(pt) 안에서 몇 줄이 될지의 어림. 구역 제목의 자리 확보(keep)에만 쓴다 — 내용의 위치를 정하는 데 쓰지 않는다.
 * 한글 등 전각 글자는 글자 크기만큼, 그 밖의 글자는 0.7배로 세고 한 줄을 더한다(낱말·문장부호가 줄 끝에서 넘어가는 몫).
 * 보통은 크게 잡히지만(한글 50자가 실제 1줄인데 3줄로 나온다) 폭이 넓은 영문 대문자("W")가 이어지면 모자라게 잡힌다.
 */
function estimateLines(text: string | null, fontSize: number, width: number): number {
  if (!hasText(text)) return 0;
  return text.split("\n").reduce((sum, line) => {
    let units = 0;
    for (const char of line) units += char.charCodeAt(0) > 0x2e7f ? 1 : 0.7;
    return sum + Math.max(1, Math.ceil((units * fontSize) / Math.max(width, fontSize))) + (units * fontSize > width ? 1 : 0);
  }, 0);
}

/** 표 구역의 제목 자리 확보: 제목 + 머리글 줄 + 첫 줄(어림)이 한 쪽에 들어갈 때만 제목을 그 쪽에 둔다. */
function tableKeep<T>(columns: Column<T>[], rows: T[]): number {
  const rowHeight = (texts: (string | null)[]) => {
    const lines = Math.max(1, ...columns.map((column, i) => estimateLines(texts[i], cellText.fontSize, (CONTENT_WIDTH * parseFloat(column.width)) / 100 - 12)));
    return lines * cellText.fontSize * cellText.lineHeight + 11;
  };
  // + 1: 머리글 줄의 위 선
  const head = rowHeight(columns.map((column) => column.label)) + 1;
  const first = rows.length > 0 ? rowHeight(columns.map((column) => column.value(rows[0]))) : 0;
  // + 3: 여유. 딱 맞게 잡으면 제목·머리글만 남고 첫 줄이 넘어간다(훑어 보며 확인)
  return Math.max(TITLE_KEEP, Math.ceil(TITLE_HEIGHT + head + first) + 3);
}

/** 제품 한 건의 높이 어림. "제품 소개" 구역 제목의 자리 확보에만 쓴다(estimateLines 의 한계 그대로 — 보통 크게, 폭 넓은 영문이 이어지면 모자라게 잡힌다). */
function estimateProductHeight(product: BrochureProduct, hasPhoto: boolean): number {
  const width = CONTENT_WIDTH - (hasPhoto ? 132 : 0);
  const text =
    estimateLines(product.name, 11.5, width) * 11.5 * 1.4 +
    (hasText(product.spec) ? estimateLines(product.spec, 9, width) * 9 * 1.45 + 2 : 0) +
    (hasText(product.text) ? estimateLines(product.text, body.fontSize, width) * body.fontSize * body.lineHeight + 4 : 0);
  return Math.ceil(Math.max(text, hasPhoto ? 90 : 0) + 19);
}

function Section({ title, keep = TITLE_KEEP, children }: { title: string; keep?: number; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      {/*
        제목만 쪽 끝에 홀로 남지 않게 한다. minPresenceAhead 는 듣지 않았다(렌더해 확인).
        제목 칸을 쪼개지지 않는 높이 keep(기본 TITLE_KEEP)짜리로 만들고 음수 여백으로 다음 내용을 끌어올린다.
        남은 자리가 keep 보다 작으면 제목이 다음 쪽으로 넘어간다.
      */}
      <View wrap={false} style={{ height: keep, marginBottom: TITLE_HEIGHT - keep }}>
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
      col("인증명", 23, (r) => r.name),
      col("분류", 12, (r) => r.category),
      // 14자리 숫자로 된 인증번호(9.5pt 에서 약 77pt)가 한 줄에 들어가는 폭. 숫자 덩어리는 칸 안에서 줄바꿈되지 않아 좁으면 옆 칸을 덮는다
      col("인증번호", 21, (r) => r.certNo),
      col("인증기관", 16, (r) => r.issuer),
      // issued_on(화면의 "취득일") ~ expires_on 이다. 증서의 유효기간 시작일은 이 날짜와 다를 수 있어 "유효기간"이라 부르지 않고, 화면의 입력란 이름을 그대로 쓴다
      col("취득일 ~ 만료일", 20, (r) => r.period),
      col("인증 범위", 20, (r) => r.scope),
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
  // "제품 소개" 제목 아래에 첫 묶음의 머리(소제목 + 첫 제품 — 쪼개지지 않는 한 칸)가 들어갈 자리의 어림.
  // 소제목이 없으면(분류가 하나도 없으면) 구역 제목의 기본 자리 확보만 쓴다.
  const firstGroup = data.productGroups[0];
  const productKeep =
    firstGroup && firstGroup.category !== null && firstGroup.products.length > 0
      ? TITLE_HEIGHT +
        estimateLines(firstGroup.category, 11, CONTENT_WIDTH - 14) * 11 * 1.3 +
        8 +
        GROUP_TITLE_GAP +
        estimateProductHeight(firstGroup.products[0], imageSource(firstGroup.products[0].photo, images) !== null) +
        4
      : TITLE_KEEP;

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
          <Section title="인증 현황" keep={tableKeep(certColumns, data.certifications)}>
            <DataTable columns={certColumns} rows={data.certifications} />
          </Section>
        ) : null}

        {data.intellectualProperties.length > 0 ? (
          <Section title="특허·상표" keep={tableKeep(ipColumns, data.intellectualProperties)}>
            <DataTable columns={ipColumns} rows={data.intellectualProperties} />
          </Section>
        ) : null}

        {data.exhibitions.length > 0 ? (
          <Section title="전시회 참가" keep={tableKeep(exhibitionColumns, data.exhibitions)}>
            <DataTable columns={exhibitionColumns} rows={data.exhibitions} />
          </Section>
        ) : null}

        {data.exports.length > 0 ? (
          <Section title="수출 실적" keep={tableKeep(exportColumns, data.exports)}>
            <DataTable columns={exportColumns} rows={data.exports} />
          </Section>
        ) : null}

        {data.productGroups.length > 0 ? (
          <Section title="제품 소개" keep={Math.max(TITLE_KEEP, Math.ceil(productKeep))}>
            {data.productGroups.map((group, groupIndex) => {
              const renderProduct = (product: BrochureProduct, index: number) => {
                const photo = imageSource(product.photo, images);
                return (
                  <View key={index} style={index === 0 ? [styles.product, styles.productFirst] : styles.product} wrap={false}>
                    {/* eslint-disable-next-line jsx-a11y/alt-text -- @react-pdf 의 Image 는 alt 가 없다 */}
                    {photo ? <Image src={photo} style={styles.productPhoto} /> : null}
                    <View style={styles.productBody}>
                      <Text style={styles.productName}>{product.name}</Text>
                      {hasText(product.spec) ? <Text style={styles.sub}>{product.spec}</Text> : null}
                      {hasText(product.text) ? <Text style={styles.productText}>{product.text}</Text> : null}
                    </View>
                  </View>
                );
              };
              return (
                <View key={groupIndex} style={groupIndex > 0 ? styles.productGroup : undefined}>
                  {/*
                    분류 소제목(분류가 하나도 없으면 null — 소제목이 없다). 소제목과 첫 제품을 쪼개지지 않는 한 칸에
                    자연 높이로 넣는다: 소제목만 쪽 끝에 홀로 남지 않고, 소제목이 두 줄이 되어도 첫 제품과 겹치지 않는다
                    (고정 높이 칸 + 음수 여백으로 했을 때는 두 줄짜리 소제목이 첫 제품을 덮었다).
                  */}
                  {group.category !== null && group.products.length > 0 ? (
                    <View wrap={false}>
                      <Text style={styles.groupTitle}>{group.category}</Text>
                      {renderProduct(group.products[0], 0)}
                    </View>
                  ) : null}
                  {group.products.map((product, index) => (group.category !== null && index === 0 ? null : renderProduct(product, index)))}
                </View>
              );
            })}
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
          <Section title="조직 및 부서별 담당자" keep={tableKeep(orgColumns, data.organization)}>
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
