import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { PDF_FONT_FAMILY, registerPdfFonts } from "./fonts";

/**
 * 한글 PDF 스파이크 문서(M0). 회사소개서·거래명세서를 만들기 전에
 * "한글 문단이 쪽을 넘어가도 글자가 깨지지 않고, 표와 굵은 글씨가 나온다"를 확인하는 용도다.
 * 내용은 모두 지어낸 샘플이며 실제 회사 정보가 아니다.
 */
export const SPIKE_TITLE = "[샘플] 한글 PDF 출력 확인서";

/** 굵은 글씨로 찍는 문장들 */
export const SPIKE_BOLD_SENTENCES = [
  "이 문서는 한글 글꼴이 PDF에 올바르게 들어가는지 확인하는 샘플입니다.",
  "굵은 글씨와 보통 글씨가 서로 다른 글꼴 파일로 찍혀야 합니다.",
] as const;

const PARAGRAPH_SEEDS = [
  [
    "발주가 들어오면 영업 담당자가 품목과 수량, 납기를 등록합니다.",
    "등록된 발주는 생산팀 현황판에 바로 나타나고, 가용재고로 채울 수 없는 수량만 생산 필요수량으로 계산됩니다.",
    "생산팀장은 필요수량을 보고 생산지시를 내리며, 현장 작업자는 패드에서 시작과 완료를 누릅니다.",
  ],
  [
    "생산 실적을 등록하면 자재 출고와 완제품 입고가 한 번에 기록됩니다.",
    "완제품은 제조일자별 LOT로 묶이고, 품질 확인이 끝나기 전까지는 출고할 수 없는 격리 상태로 남습니다.",
    "소비기한이 가까운 LOT부터 먼저 나가도록 출고 계획이 선입선출 순서로 잡힙니다.",
  ],
  [
    "물류 담당자는 출고 계획에 따라 LOT 바코드를 스캔하고 수량을 입력합니다.",
    "다른 품목을 스캔하면 화면 전체가 붉게 바뀌며 진행이 막히고, 수량이 모자라면 부분출고를 직접 골라야 합니다.",
    "출고를 확정하면 재고가 줄고 거래명세서가 자동으로 만들어집니다.",
  ],
  [
    "대표는 스마트폰으로 오늘의 발주, 생산, 출고, 미수금 현황을 한 화면에서 확인합니다.",
    "납기 지연이나 재고 부족처럼 주의가 필요한 항목은 따로 모아서 보여 줍니다.",
    "직원이 바뀌어도 직무에 붙은 업무와 매뉴얼은 그대로 남아 후임자에게 이어집니다.",
  ],
] as const;

const REPEAT = 4;

/**
 * 본문 문단(문장 배열). 같은 흐름을 차수만 바꿔 반복해 2쪽을 넘긴다. 문장마다 번호가 달라 서로 구별된다.
 * 한 문단이 열두 문장(열 줄 안팎)이라 쪽 경계에서 문단이 둘로 나뉜다.
 */
export const SPIKE_PARAGRAPHS: string[][] = Array.from({ length: REPEAT }, (_, round) =>
  PARAGRAPH_SEEDS.flatMap((sentences, index) =>
    sentences.map((sentence, order) => `(${round + 1}차 ${index + 1}-${order + 1}) ${sentence}`),
  ),
);

export const SPIKE_TABLE_HEADER = ["품목", "단위", "수량", "비고"] as const;

export const SPIKE_TABLE_ROWS = [
  ["[샘플] 양념갈비 1kg", "팩", "1,250", "냉장 보관"],
  ["[샘플] 떡갈비 500g", "팩", "840", "냉동 보관"],
  ["[샘플] 포장 상자 대형", "개", "3,000", "상온 보관"],
  ["[샘플] 불고기 양념 소스", "통", "120", "원재료"],
  ["[샘플] 진공 포장 필름", "롤", "36", "부재료"],
  ["[샘플] 냉동 만두 1.2kg", "봉", "2,400", "완제품"],
] as const;

/** 통합 테스트가 "PDF 에서 추출한 글에 모두 들어 있어야 한다"고 확인하는 원문 전체 */
export const SPIKE_EXPECTED_TEXTS: string[] = [
  SPIKE_TITLE,
  ...SPIKE_BOLD_SENTENCES,
  ...SPIKE_PARAGRAPHS.flat(),
  ...SPIKE_TABLE_HEADER,
  ...SPIKE_TABLE_ROWS.flat(),
];

const BORDER = "#9ca3af";

const FONT_SIZE = 11;

// @react-pdf/renderer 4.9.2 의 줄 간격 규칙(이 저장소에서 확인):
// - 단위 없는 lineHeight 는 "같은 스타일 객체에 적힌 fontSize"에 곱해진다. fontSize 가 그 객체에 없으면
//   상속값이 아니라 기본값 18 에 곱해져 줄 간격이 벌어진다. 그래서 lineHeight 와 fontSize 를 항상 같이 적는다.
// - Page 스타일에 lineHeight 를 두면 `fixed` + `render` 로 찍는 쪽 번호가 출력되지 않는다. Page 에는 두지 않는다.
const body = { fontSize: FONT_SIZE, lineHeight: 1.7 } as const;

const styles = StyleSheet.create({
  page: {
    fontFamily: PDF_FONT_FAMILY,
    fontSize: FONT_SIZE,
    color: "#111827",
    paddingTop: 56,
    paddingBottom: 64,
    paddingHorizontal: 56,
  },
  title: { fontSize: 20, fontWeight: 700, marginBottom: 12 },
  bold: { fontWeight: 700 },
  lead: { ...body, marginBottom: 14 },
  paragraph: { ...body, marginBottom: 10, textAlign: "justify" },
  tableTitle: { fontSize: 13, fontWeight: 700, marginTop: 8, marginBottom: 6 },
  table: { borderTopWidth: 1, borderLeftWidth: 1, borderColor: BORDER, marginBottom: 16 },
  row: { flexDirection: "row" },
  headerRow: { flexDirection: "row", backgroundColor: "#f3f4f6" },
  cell: {
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: BORDER,
    paddingVertical: 4,
    paddingHorizontal: 6,
    fontSize: FONT_SIZE,
    lineHeight: 1.4,
  },
  cellName: { width: "46%" },
  cellUnit: { width: "12%", textAlign: "center" },
  cellQty: { width: "16%", textAlign: "right" },
  cellNote: { width: "26%" },
  pageNumber: {
    position: "absolute",
    bottom: 28,
    left: 0,
    right: 0,
    textAlign: "center",
    fontSize: 9,
    color: "#6b7280",
  },
});

const COLUMN_STYLES = [styles.cellName, styles.cellUnit, styles.cellQty, styles.cellNote];

export function SpikeDocument() {
  return (
    <Document title={SPIKE_TITLE} language="ko">
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>{SPIKE_TITLE}</Text>
        <Text style={styles.lead}>
          <Text style={styles.bold}>{SPIKE_BOLD_SENTENCES[0]}</Text>{" "}
          <Text style={styles.bold}>{SPIKE_BOLD_SENTENCES[1]}</Text>
        </Text>

        <Text style={styles.tableTitle}>표</Text>
        <View style={styles.table}>
          <View style={styles.headerRow}>
            {SPIKE_TABLE_HEADER.map((label, index) => (
              <Text key={label} style={[styles.cell, COLUMN_STYLES[index], styles.bold]}>
                {label}
              </Text>
            ))}
          </View>
          {SPIKE_TABLE_ROWS.map((row) => (
            <View key={row[0]} style={styles.row} wrap={false}>
              {row.map((value, index) => (
                <Text key={index} style={[styles.cell, COLUMN_STYLES[index]]}>
                  {value}
                </Text>
              ))}
            </View>
          ))}
        </View>

        <Text style={styles.tableTitle}>본문</Text>
        {SPIKE_PARAGRAPHS.map((sentences, index) => (
          <Text key={index} style={styles.paragraph}>
            {sentences.join(" ")}
          </Text>
        ))}

        <Text
          style={styles.pageNumber}
          fixed
          render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`}
        />
      </Page>
    </Document>
  );
}

/** 스파이크 문서를 PDF 바이트로 렌더한다(Route Handler 와 통합 테스트가 같이 쓴다). */
export async function renderSpikePdf(): Promise<Buffer> {
  registerPdfFonts();
  return renderToBuffer(<SpikeDocument />);
}
