import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, like } from "drizzle-orm";
import {
  appUser,
  certification,
  companyHistory,
  companyProfile,
  exhibition,
  exportRecord,
  intellectualProperty,
  item,
  itemBarcode,
  partner,
} from "@/db/schema";
import type { Db } from "@/lib/db";
import { getCompanyName, getSetting } from "@/lib/settings";
import { getAttachment, removeFiles, runUpload } from "@/lib/storage";
import { BROCHURE_INCLUDE_ORG_KEY } from "@/modules/company/brochure";
import { CERTIFICATE_KIND, LOGO_OWNER } from "@/modules/company/queries";
import {
  removeCompanyLogo,
  saveCertification,
  saveCompanyProfile,
  saveExhibition,
  saveExportRecord,
  saveHistory,
  saveIntellectualProperty,
  savePartner,
  setBrochureIncludeOrg,
  setCertificateFile,
} from "@/modules/company/service";
import {
  certificationSchema,
  companyProfileSchema,
  exportRecordSchema,
  formatHistoryPeriod,
  historySchema,
  intellectualPropertySchema,
} from "@/modules/company/validators";
import { saveItem } from "@/modules/inventory/service";

/**
 * (주)알앤알코리아가 준 자료(2026-12-02, 폴더 `(주)알앤알코리아_20261202`)의 내용을 회사정보에 넣는다.
 * `pnpm db:import:company-docs`(scripts/import-company-docs.ts)가 부른다. 기본 시드·시연 시드가 아니다(E2E·테스트 DB 에는 들어가지 않는다).
 *
 * - **자료에 적힌 값만 넣는다.** 적혀 있지 않은 칸(설립일, 이메일, 업종, 특허·상표의 만료일, 직접수출의 상대국 등)은 비워 둔다.
 *   각 값 옆 주석이 출처 파일이다. 값은 원본 PDF 와 독립 추출본(두 번 읽어 대조한 것) 양쪽에 맞춰 두었다. 고칠 때는 원본과 다시 대조한다.
 * - **넣지 않는 것(사용자 결정 대기)**: 제품 45건(자료에 품목 코드가 없다), 직원·조직(사번·부서장·계정이 없다), 거래처, 생산일지 양식의 점검 항목.
 * - 개인정보(대표자 생년월일, 발명자 주민등록번호·주소, 연구원 주민등록번호·학위)는 넣지 않는다.
 *   **개인정보가 찍힌 사본 PDF 의 원본은 기본으로 올리지 않는다**(`DocCertification.personalInfo`). 인증서 사본은 `company.view`(사무 전원)에게
 *   서빙되기 때문이다. 폴더에 개인정보를 가린 사본(`maskedFile`)이 있으면 그것을 올리고, 없으면 사본 없이 둔다.
 *   원본은 `includePersonal`(스크립트의 `--include-personal`)을 줄 때만 올린다.
 * - 쓰기는 모두 각 모듈의 service 를 거친다(감사 기록이 남는다). 입력은 화면과 같은 zod 스키마로 검증한다.
 * - 멱등: 인증은 인증번호, 특허·상표는 등록번호, 연혁은 제목, 수출 실적은 비고의 `[자료 …]` 표식으로 찾아 **없을 때만** 넣는다.
 *   이미 있는 행은 건드리지 않는다(화면에서 고친 값을 덮지 않는다). 기본현황은 사업자등록번호가 비어 있을 때만 채운다.
 *   사본은 그 인증에 첨부가 없을 때만 올린다(다시 돌려도 파일이 쌓이지 않는다).
 * - 실제 사업자번호·대표자가 찍히는 회사소개서에 [샘플] 이 섞이지 않게 한다(돌릴 때마다 확인):
 *   이름이 `[샘플]`로 시작하는 연혁·인증·특허·전시회·품목·거래처는 지우지 않고 "소개서 노출"만 끈다(지우면 `pnpm db:seed` 가 되살린다.
 *   기본 시드는 다시 돌려도 노출 값을 되살리지 않는다). 파일 이름이 `[샘플]`로 시작하는 로고(시연 시드의 띠무늬 그림)는 지운다.
 *   조직 구역(`app_setting.brochure_include_org`)은 **설정 값이 아직 없을 때만** 끈다 — 기본 시드의 직원·부서·직무가 모두 [샘플] 이기 때문이다.
 *   사람이 "구성 저장"으로 한 번 정한 값(켬·끔)은 다시 돌려도 덮지 않는다.
 */

// ───────────────────────── 기본현황 ─────────────────────────

export const DOC_COMPANY_PROFILE = {
  // 회사명은 바꾸지 않는다(지금 값 유지). 문서마다 표기가 다르다: "주식회사 알앤알코리아 농업회사법인"(벤처기업확인서·상표등록증·특허증),
  // "(주)알앤알코리아 농업회사법인"(기업부설연구소), "주식회사 알앤알코리아"(가족친화인증서·회사소개서), "알앤알코리아"(HACCP 업소명).
  //
  // 영문명: 실라리안 인증서 영문면에 글자로 적힌 표기다("Ltd" 뒤에 마침표가 없다 — 문서 그대로).
  // 상표등록증(영문)의 상표 견본에는 "RNRKOREA Co., Ltd."(Agricultural 없음, 마침표 있음)로 그려져 있다. 견본은 도안(그림)이고
  // 회사명을 적은 칸이 아니라서 인증서의 글자 쪽을 썼다. 어느 쪽을 영문 회사명으로 쓸지는 회사가 확인해야 한다.
  nameEn: "Agricultural RNRKOREA Co., Ltd",
  bizRegNo: "657-86-01100", // 벤처기업확인서, 수출실적증명서, 수출신고필증
  ceoName: "최지훈", // HACCP·이노비즈·벤처기업·실라리안(대표자 칸), 수출신고필증. 기업부설연구소·가족친화인증서에는 대표자 칸이 없다
  foundedOn: "", // 회사소개서에 "2016년 시작"뿐 — 날짜가 없어 비운다(연혁에 연도로 넣는다)
  // 회사소개서 24쪽, 기업부설연구소·실라리안·상표등록증·특허증. 다른 문서의 표기: "…92(1층)"(HACCP), "…92 알앤알코리아"(벤처·가족친화), "경북 …"(이노비즈)
  address: "경상북도 김천시 어모면 산업단지6로 92",
  phone: "054-432-8808", // 회사소개서 24쪽
  fax: "054-432-8809", // 회사소개서 24쪽
  email: "", // 자료에 없음
  website: "www.sweetpalette.kr", // 회사소개서 24쪽
  // 업종: 사업자등록상의 업종·업태는 자료 어디에도 없다. 회사소개서 표지의 문구("카페 & 베이커리 전문 기업", "디저트 도·소매 전문")는
  // 홍보 문구이고 소개서 개요 표에 "업종"으로 찍히므로 넣지 않는다.
  businessType: "",
  // 회사소개서 3쪽 본문. 글자는 그대로이고 줄바꿈만 문장 단위로 다시 묶었다(원문은 8줄). 원문의 "(주)알앤알코리아 는"은 붙여 썼다.
  businessSummary:
    "(주)알앤알코리아는 2016년 시작하여 다양한 맛의 커피콩빵 및 반죽을 꾸준히 연구 개발, 생산하여 고객에게 단순한 간식이 아닌 간식이 주는 행복을 전하는 달콤한 디저트 회사입니다.\n" +
    "오랜 경험과 노하우를 바탕으로 위생적이고 안전한 생산시스템을 갖추고 있어 믿을 수 있고 맛있는 디저트를 합리적인 가격으로 제안 드립니다.\n" +
    "알앤알코리아와 인연이 되어 다양하고 맛있는 디저트를 통해 행복과 달콤한 휴식을 전할 수 있기를 희망합니다.",
  // 회사소개서 2쪽(목차 쪽)의 문구. 문서가 "비전"이라고 부른 글은 아니다(그런 제목의 글이 없다) — 회사가 확인해야 한다.
  vision: "알앤알코리아는 간식이 주는 행복함을 전합니다",
};

// ───────────────────────── 연혁 ─────────────────────────
// 자료에 연혁 표는 없다. "처음 일어난 날"이 문서에 적힌 것만 넣는다. 이노비즈·벤처·실라리안·가족친화는 현재 유효기간만 적혀 있어 넣지 않는다.
// 2016 줄만 회사소개서의 문장에서 왔고, 나머지 네 줄은 증서에 적힌 날짜(최초인증일·등록일·최초인정일)다 — 제목은 그 날짜에 일어난 일만 말한다.
// 제목이 멱등 키다(바꾸면 다시 돌렸을 때 한 줄이 더 들어간다).

export const DOC_HISTORY = [
  // 회사소개서 3쪽 "(주)알앤알코리아 는 2016년 시작하여 다양한 맛의 커피콩빵 및 반죽을 꾸준히 연구 개발, 생산하여 …". "설립"이라고 적혀 있지 않아 "시작"으로 둔다.
  // 설명은 비운다: 그 문장은 "2016년에 한 일"이 아니라 지금까지 해 온 일을 말하고, 줄여 쓰면 문서에 없는 문구가 된다(원문은 사업 소개에 그대로 있다)
  { period: "2016", title: "(주)알앤알코리아 시작", description: null, sortOrder: 10 },
  // HACCP 인증서 "(최초인증일 : 2020.02.12)". 식품종별·중요관리점은 지금 인증서의 값이라 2020년의 사실로 적지 않는다
  { period: "2020-02-12", title: "식품안전관리인증기준(HACCP) 적용업소 최초 인증", description: null, sortOrder: 20 },
  { period: "2021-02-17", title: "상표 등록 2건", description: "제40-1694018호, 제40-1694019호", sortOrder: 30 }, // 상표등록증 2건의 등록일
  { period: "2022-03-03", title: "기업부설연구소 최초 인정", description: null, sortOrder: 40 }, // 기업부설연구소 인정서 "(최초인정일 : 2022년 3월 3일)"
  { period: "2023-02-24", title: "특허 등록: 호두 향이 증진된 호두콩빵의 제조방법", description: "제10-2505274호", sortOrder: 50 }, // 특허증의 등록일
];

// ───────────────────────── 인증 ─────────────────────────
// **issuedOn 의 기준은 여섯 건 모두 같다: 증서 본문 아래에 찍힌 날짜(증서 날짜).** 여섯 문서에 빠짐없이 있는 날짜가 이것뿐이다
// (최초 인증일은 HACCP·연구소에만, 유효기간 시작일은 연구소에 없다). 유효기간 시작일·최초 인증일이 증서 날짜와 다르면 비고에 적는다.
// 회사소개서 PDF 는 issuedOn ~ expiresOn 을 "취득일 ~ 만료일" 칸에 찍는다("유효기간"이라 부르지 않는다). HACCP(유효기간은 2026-02-12 부터)과
// 벤처(2025-04-16 부터), 기업부설연구소(시작일이 문서에 없음)는 증서 날짜가 유효기간 시작일과 다르기 때문이다(`company-docs.test.ts`가 고정).
// 인증번호는 문서 표기 그대로이고 멱등 키다. 발급 기관은 서명자("…장", "…장관", "…지사")가 아니라 기관 이름으로 적었다.

export type DocCertification = {
  name: string;
  category: string;
  certNo: string;
  issuer: string;
  issuedOn: string;
  expiresOn: string;
  scope: string | null;
  sortOrder: number;
  note: string | null;
  /** 자료 폴더 안의 사본 파일(상대 경로) */
  file: string;
  /** 사본에 찍힌 개인정보(있으면 `includePersonal` 없이는 원본을 올리지 않는다). 원본 9건을 쪽마다 보고 확인했다 */
  personalInfo?: string;
  /**
   * 개인정보를 가린 사본(상대 경로). `includePersonal` 이 없을 때 원본 대신 이것을 올린다. 폴더에 없으면 사본 없이 둔다(원본으로 넘어가지 않는다).
   * 가린 파일은 올리기 전에 직접 확인한다: 글자층이 없고(쪽이 통째로 그림), 가린 칸이 그림의 픽셀에 들어 있어야 한다(그림 위에 얹은 사각형이면 밑의 글자가 남는다).
   */
  maskedFile?: string;
};

const CERT_DIR = "지식재산권, 인증서_(주)알앤알코리아";

export const DOC_CERTIFICATIONS: DocCertification[] = [
  {
    name: "식품안전관리인증기준(HACCP) 적용업소 인증",
    category: "식품안전",
    certNo: "제 2020-4-0015 호",
    issuer: "한국식품안전관리인증원",
    issuedOn: "2026-01-30",
    expiresOn: "2029-02-11",
    scope: "식품종별: 빵류. 중요관리점: 가열(철판)공정, 가열(오븐)공정, 금속검출공정, 냉동공정",
    sortOrder: 10,
    note: "증서 날짜 2026-01-30. 유효기간 2026-02-12 ~ 2029-02-11. 최초 인증일 2020-02-12. 조건: 소규모 HACCP 관리기준 적용. 업소 소재지: 산업단지6로 92(1층)",
    file: `${CERT_DIR}/HACCP_(주)알앤알코리아.pdf`,
    personalInfo: "1쪽에 대표자 생년월일",
    // 자료 폴더에 함께 있는 가린 사본(2쪽, 쪽마다 200ppi 그림 1장·글자층 없음). 내장 그림을 뽑아 생년월일 칸이 검게 칠해진 것을 확인했다.
    // 인증번호·유효기간·식품종별·중요관리점은 그대로 보인다. 2쪽(변경 및 처분사항·별지)에는 확인자 이름만 있다
    maskedFile: `${CERT_DIR}/HACCP_(주)알앤알코리아_생년월일가림.pdf`,
  },
  {
    name: "기술혁신형 중소기업(Inno-Biz) 확인",
    category: "기업 인증",
    // 사본 PDF 안의 그림이 96ppi 라 0/O·1/l 을 글꼴로만 갈랐다(두 번의 독립 판독이 같은 값). 원본 확인서와 한 번 맞춰 볼 값이다
    certNo: "제R210305-02123호",
    issuer: "중소벤처기업부",
    issuedOn: "2024-12-22",
    expiresOn: "2027-12-21",
    scope: "등급 A",
    sortOrder: 20,
    note: "증서 날짜 2024-12-22. 유효기간 2024-12-22 ~ 2027-12-21",
    file: `${CERT_DIR}/이노비즈_(주)알앤알코리아.pdf`,
  },
  {
    name: "벤처기업 확인",
    category: "기업 인증",
    certNo: "제 20250422030032 호",
    issuer: "벤처기업확인기관((사)벤처기업협회)",
    issuedOn: "2025-04-22",
    expiresOn: "2028-04-15",
    scope: "확인유형: 혁신성장유형",
    sortOrder: 30,
    note: "증서 날짜 2025-04-22. 유효기간 2025-04-16 ~ 2028-04-15(시작일이 증서 날짜보다 앞선다 — 문서 그대로)",
    file: `${CERT_DIR}/벤처기업_(주)알앤알코리아.pdf`,
  },
  {
    name: "기업부설연구소 인정",
    category: "연구개발",
    certNo: "제 2022111133 호",
    issuer: "한국산업기술진흥협회",
    issuedOn: "2025-04-29",
    expiresOn: "2028-04-15",
    scope: "연구소명: (주)알앤알코리아 농업회사법인 기업부설연구소",
    sortOrder: 40,
    note: "증서 날짜 2025-04-29. 최초 인정일 2022-03-03. 신고 연월일 2025-04-22. 유효기간 2028-04-15(벤처 유효기간까지). 유효기간 시작일은 문서에 없음",
    file: `${CERT_DIR}/기업부설연구소_(주)알앤알코리아.pdf`,
  },
  {
    name: "실라리안(SILLARIAN) 인증",
    category: "지역 인증브랜드",
    certNo: "S-2024-5",
    issuer: "경상북도",
    issuedOn: "2024-01-01",
    expiresOn: "2026-12-31",
    scope: "인증제품류: 빵류",
    sortOrder: 50,
    note: "경상북도 중소기업 인증브랜드. 증서 날짜 2024-01-01. 인증기간 2024-01-01 ~ 2026-12-31",
    file: `${CERT_DIR}/실라리안_(주)알앤알코리아.pdf`,
  },
  {
    name: "가족친화인증",
    category: "기업 인증",
    certNo: "제 2025 - 0498 호", // 문서에 "2025 - 0498"로 띄어 찍혀 있다
    issuer: "성평등가족부",
    issuedOn: "2025-12-01",
    expiresOn: "2028-11-30",
    scope: null,
    sortOrder: 60,
    note: "증서 날짜 2025-12-01. 유효기간 2025-12-01 ~ 2028-11-30",
    file: `${CERT_DIR}/가족친화인증서_(주)알앤알코리아.pdf`,
  },
];

// ───────────────────────── 특허·상표 ─────────────────────────
// 등록증에 존속기간 만료일이 적혀 있지 않아 expiresOn 은 비운다(계산해서 넣지 않는다).
// 등록증에 "국가" 칸은 없다. 발급 기관이 특허청이고 증서의 문장(紋章)에 "대한민국"이 찍혀 있어 그렇게 적었다.
// 상표 2건은 등록증에 상표의 "명칭"이 글자로 없다(견본이 그림이다). 제목은 견본의 큰 글자 + 구분을 위한 괄호 설명이고, 견본의 글자는 비고에 적었다.
// 영문 견본의 "Ltd." 는 t 와 d 사이 위쪽에 잎 모양 도안이 있어 "Lt'd." 처럼 보일 수 있다(도안으로 판단. 사람이 확인할 값).
// 특허증·상표등록증의 사본은 올리지 않는다(특허·상표에는 사본 첨부 자리가 없다. 특허증에는 발명자의 주민등록번호 앞자리·주소도 있다).

export const DOC_INTELLECTUAL_PROPERTIES = [
  {
    ipType: "patent",
    title: "호두 향이 증진된 호두콩빵의 제조방법",
    applicationNo: "10-2020-0000350",
    registrationNo: "10-2505274",
    country: "대한민국",
    appliedOn: "2020-01-02",
    registeredOn: "2023-02-24",
    status: "registered",
    sortOrder: 10,
    note: "특허권자: 주식회사 알앤알코리아 농업회사법인. 발명자: 최지훈", // 특허증
  },
  {
    ipType: "trademark",
    title: "알앤알코리아 (국문 표장)",
    applicationNo: "40-2020-0002648",
    registrationNo: "40-1694018",
    country: "대한민국",
    appliedOn: "2020-01-07",
    registeredOn: "2021-02-17",
    status: "registered",
    sortOrder: 20,
    note: "표장: 도형 + \"(주)농업회사법인 알앤알코리아\". 상표권자: 주식회사 알앤알코리아 농업회사법인. 지정상품: 제 35 류 빵 도매업등 6건", // 상표등록증(국문)
  },
  {
    ipType: "trademark",
    title: "RNRKOREA Co., Ltd. (영문 표장)",
    applicationNo: "40-2020-0002650",
    registrationNo: "40-1694019",
    country: "대한민국",
    appliedOn: "2020-01-07",
    registeredOn: "2021-02-17",
    status: "registered",
    sortOrder: 30,
    note: "표장: 도형 + \"RNRKOREA Co., Ltd.\". 상표권자: 주식회사 알앤알코리아 농업회사법인. 지정상품: 제 35 류 빵 도매업등 6건", // 상표등록증(영문)
  },
];

// ───────────────────────── 수출 실적 ─────────────────────────
// 자료는 두 계통이고 서로 다른 실적이라 줄을 나눈다(문서는 둘의 합계를 주지 않는다. 합치지 않는다).
//   직접수출 = 한국무역통계진흥원 "수출실적증명서"(세관 신고 수리 기준. 금액 칸은 "금액($)" 정수, 2025년부터 "금액(원)"도 있다).
//   간접수출 = (주)한국무역정보통신(KTNET) "수출실적의 확인 및 증명발급서"(간접수출실적증명서비스. 줄마다 "…원 (USD …)", 총계는 USD).
//     이 실적이 **구매확인서**라는 것은 2022·2024년만 별지("구매확인서 발급 및 내국신용장 매입액 확인서")로 확인된다.
//     2025년 증명서 2건은 별지가 자료에 없어 구매확인서인지 내국신용장인지 문서로 확인되지 않는다 — 비고에 그렇게 적는다.
// 금액 규칙: 숫자는 모두 문서에 찍힌 값이다(환산해서 만든 값이 없다). 문서에 달러 금액이 찍혀 있으면 amount = 그 달러(USD),
//   같은 줄에 원화가 찍혀 있으면 amountKrw = 그 원화. 달러가 없는 줄(2022 구매확인서)만 amount = 원화(KRW). 2024-08 직접수출은 원화 칸이 없는 서식이다.
//   KTNET 줄은 문서에서 원화가 본 금액이고 달러가 괄호 안 환산이다(소개서에는 amount 인 달러가 찍힌다).
// 넣지 않은 것: 실적이 0 인 달·연도(2022·2023 직접수출 0건, 2023 구매확인서 0건 — 0 금액 줄을 만들지 않는다. 2023년은 줄이 없다).
// 품명·상대국은 문서에 있는 줄만 채운다(직접수출 증명서에는 칸이 없다. 2026년만 수출신고필증이 함께 있다).
// 2026년: 증명서의 기간이 2026-01-01 ~ 2026-07-22(수리일)이다. **연간 실적이 아니다** — 비고에 적는다. 그 뒤의 실적은 자료에 없다.
//   증명서의 6월 2건($5,354 · 8,200,000원)은 수출신고필증 1건의 란 2개와 금액이 맞는다($5,239 + $115, 8,024,000 + 176,000).
//   란별로 두 줄로 넣고, STRETCH WRAP(8EA, $115, 세번부호 3920.10-0000)은 회사 제품이 아닌 것으로 보여 소개서 노출을 끈다(실적 합계에는 들어 있다. 문서에 용도는 적혀 있지 않다 — 사람이 확인할 값).
// 비고 맨 앞의 `[자료 …]` 가 멱등 표식이다(바꾸면 다시 넣었을 때 중복된다).
// 발급확인번호(DB25…, DK26…, DZ26…)는 스캔본에서 I/1·O/0·Z/2·S/5 를 글꼴로만 갈라 읽은 값이다(발급일과 맞는 자리는 확인했다).

export type DocExportRecord = {
  year: number;
  month: number | "";
  country: string;
  productDesc: string;
  amount: string;
  currency: string;
  amountKrw: string;
  note: string;
  /** 기본 true */
  showInBrochure?: boolean;
};

export const DOC_EXPORT_RECORDS: DocExportRecord[] = [
  {
    year: 2022,
    month: "",
    country: "",
    productDesc: "",
    amount: "524340",
    currency: "KRW",
    amountKrw: "524340",
    note: "[자료 2022-간접] 간접수출(구매확인서) 1건 524,340원. 월·품명·달러 금액은 자료에 없음. KTNET 구매확인서 발급 및 내국신용장 매입액 확인서(2025-01-16 발급)",
  },
  {
    year: 2024,
    month: 8,
    country: "",
    productDesc: "",
    amount: "165",
    currency: "USD",
    amountKrw: "",
    note: "[자료 2024-08-직접] 직접수출 1건 $165. 수출실적증명서(한국무역통계진흥원, 2025-01-16 발급, 발급확인번호 DB25Y01I1672495). 상대국·품명·원화 금액은 증명서에 없음",
  },
  {
    year: 2024,
    month: 9,
    country: "",
    productDesc: "알앤알 커피콩빵 (소) 90g *30",
    amount: "1315.87",
    currency: "USD",
    amountKrw: "1748000",
    note: "[자료 2024-09-26-간접] 간접수출(구매확인서) 2024-09-26. 문서 표기: 1,748,000원 (USD 1,315.87). KTNET 수출실적의 확인 및 증명발급서(증명발급번호 KTNET241008N0028)와 별지",
  },
  {
    year: 2025,
    month: 3,
    country: "",
    productDesc: "커피콩빵",
    amount: "8140.04",
    currency: "USD",
    amountKrw: "11927600",
    note: "[자료 2025-03-27-간접] 간접수출 2025-03-27. 문서 표기: 11,927,600원 (USD 8,140.04). KTNET 수출실적의 확인 및 증명발급서(증명발급번호 KTNET250421M0028). 구매확인서·내국신용장 구분은 자료에 없음(별지 없음)",
  },
  {
    year: 2025,
    month: 5,
    country: "",
    productDesc: "냉)미니크로와상",
    amount: "14019.35",
    currency: "USD",
    amountKrw: "20000000",
    note: "[자료 2025-05-07-간접] 간접수출 2025-05-07. 문서 표기: 20,000,000원 (USD 14,019.35). KTNET 수출실적의 확인 및 증명발급서(증명발급번호 KTNET260130P0064). 구매확인서·내국신용장 구분은 자료에 없음",
  },
  {
    year: 2025,
    month: 6,
    country: "",
    productDesc: "냉)미니크로와상",
    amount: "5088.32",
    currency: "USD",
    amountKrw: "7000000",
    note: "[자료 2025-06-02-간접] 간접수출 2025-06-02. 문서 표기: 7,000,000원 (USD 5,088.32). KTNET 수출실적의 확인 및 증명발급서(증명발급번호 KTNET260130P0064). 구매확인서·내국신용장 구분은 자료에 없음",
  },
  {
    year: 2025,
    month: 6,
    country: "",
    productDesc: "냉)미니크로와상",
    amount: "13015.55",
    currency: "USD",
    amountKrw: "17748000",
    // 이 증명서의 "총계 USD 32,123.21"은 세 줄의 합(32,123.22)과 0.01 다르다(원본이 그렇다). 줄마다 찍힌 값을 넣었다
    note: "[자료 2025-06-17-간접] 간접수출 2025-06-17. 문서 표기: 17,748,000원 (USD 13,015.55). KTNET 수출실적의 확인 및 증명발급서(증명발급번호 KTNET260130P0064). 구매확인서·내국신용장 구분은 자료에 없음",
  },
  {
    year: 2025,
    month: 12,
    country: "",
    productDesc: "",
    amount: "33252",
    currency: "USD",
    amountKrw: "49046000",
    note: "[자료 2025-12-직접] 직접수출 3건, 20,280kg, $33,252 · 49,046,000원. 수출실적증명서(한국무역통계진흥원, 2026-02-20 발급, 발급확인번호 DK26Z02S2062958). 상대국·품명은 증명서에 없음",
  },
  {
    year: 2026,
    month: 6,
    country: "GUAM",
    productDesc: "GALBI MARINADE (10KG) 236EA",
    amount: "5239",
    currency: "USD",
    amountKrw: "8024000",
    note: "[자료 2026-06-직접-1] 직접수출. 수출신고필증 11330-26-060167X(2026-06-18 수리) 1란, 구매자 FURIOUS IMPORTS. 수출실적증명서(발급확인번호 DZ26Q07I2340530)의 2026년 6월 2건 2,386kg $5,354 · 8,200,000원 중 하나. 증명서 기간은 2026-01-01 ~ 2026-07-22(7월 22일까지의 실적. 연간 아님)",
  },
  {
    year: 2026,
    month: 6,
    country: "GUAM",
    productDesc: "STRETCH WRAP 8EA",
    amount: "115",
    currency: "USD",
    amountKrw: "176000",
    showInBrochure: false,
    note: "[자료 2026-06-직접-2] 직접수출. 수출신고필증 11330-26-060167X(2026-06-18 수리) 2란(품명 STRETCH WRAP, 세번부호 3920.10-0000. 회사 제품이 아닌 것으로 보여 소개서에는 내지 않음). 수출실적증명서의 2026년 6월 2건 $5,354 중 하나. 증명서 기간은 2026-01-01 ~ 2026-07-22(7월 22일까지의 실적. 연간 아님)",
  },
];

// ───────────────────────── 실행 ─────────────────────────

export type ImportCompanyDocsResult = {
  profile: "filled" | "kept";
  history: number;
  certifications: number;
  intellectualProperties: number;
  exportRecords: number;
  /** 올린 인증서 사본 파일 수 */
  certificateFiles: number;
  /** 폴더에 없거나 읽지 못해 올리지 않은 사본 */
  missingFiles: string[];
  /** 개인정보가 찍혀 있어 올리지 않은 사본("파일 — 이유"). 가린 사본을 대신 올렸으면 여기에 들지 않는다 */
  skippedPersonalFiles: string[];
  /** 원본 대신 올린 가린 사본 */
  maskedFiles: string[];
  /** 소개서 노출을 끈 [샘플] 행 수(연혁·인증·특허·전시회·품목·거래처) */
  samplesHidden: number;
  /** [샘플] 로고를 지웠는가 */
  sampleLogoRemoved: boolean;
  /** 조직 구역: 이번에 껐는가("off"), 이미 정해진 값을 그대로 뒀는가("kept") */
  organization: "off" | "kept";
};

const SAMPLE = "[샘플]%";

/** 행에서 created_at·updated_at 을 뺀 값(service 의 입력 모양). */
function withoutTimestamps<T extends { createdAt: Date; updatedAt: Date }>(row: T): Omit<T, "createdAt" | "updatedAt"> {
  const copy: Partial<T> = { ...row };
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy as Omit<T, "createdAt" | "updatedAt">;
}

/**
 * 자료를 넣는다. `dir` 은 자료 폴더(인증서 사본을 읽는다. 없으면 사본은 올리지 않는다).
 * `includePersonal` 이 없으면 개인정보가 찍힌 사본(HACCP — 대표자 생년월일)의 원본은 올리지 않고, 폴더에 가린 사본이 있으면 그것을 올린다.
 * 감사 기록의 행위자는 사용 중인 대표 계정이다(없으면 오류 — 기본 시드를 먼저 넣는다).
 */
export async function importCompanyDocs(db: Db, options: { now: Date; dir?: string; includePersonal?: boolean }): Promise<ImportCompanyDocsResult> {
  const { now, dir, includePersonal = false } = options;
  const [ceo] = await db
    .select({ id: appUser.id })
    .from(appUser)
    .where(and(eq(appUser.role, "ceo"), eq(appUser.isActive, true)))
    .orderBy(appUser.id)
    .limit(1);
  if (!ceo) throw new Error("사용 중인 대표 계정이 없습니다. 기본 시드(pnpm db:seed)를 먼저 넣어 주세요.");
  const actor = { id: ceo.id };

  const result: ImportCompanyDocsResult = {
    profile: "kept",
    history: 0,
    certifications: 0,
    intellectualProperties: 0,
    exportRecords: 0,
    certificateFiles: 0,
    missingFiles: [],
    skippedPersonalFiles: [],
    maskedFiles: [],
    samplesHidden: 0,
    sampleLogoRemoved: false,
    organization: "kept",
  };

  const removedKeys = await db.transaction(async (tx) => {
    // 기본현황: 사업자등록번호가 비어 있을 때만(기본 시드 직후이거나 아직 아무도 채우지 않았을 때)
    const [profile] = await tx.select({ bizRegNo: companyProfile.bizRegNo }).from(companyProfile).where(eq(companyProfile.id, 1)).limit(1);
    if (!profile?.bizRegNo) {
      const input = companyProfileSchema.parse({ companyName: await getCompanyName(tx), ...DOC_COMPANY_PROFILE });
      await saveCompanyProfile(tx, { actor, input, now });
      result.profile = "filled";
    }

    for (const row of DOC_HISTORY) {
      const found = await tx.select({ id: companyHistory.id }).from(companyHistory).where(eq(companyHistory.title, row.title)).limit(1);
      if (found.length > 0) continue;
      await saveHistory(tx, { actor, input: historySchema.parse({ ...row, description: row.description ?? "", showInBrochure: true }), now });
      result.history += 1;
    }

    for (const row of DOC_CERTIFICATIONS) {
      const found = await tx.select({ id: certification.id }).from(certification).where(eq(certification.certNo, row.certNo)).limit(1);
      if (found.length > 0) continue;
      // 스키마에 없는 `file`·`personalInfo` 는 parse 가 버린다.
      const input = certificationSchema.parse({ ...row, scope: row.scope ?? "", note: row.note ?? "", showInBrochure: true });
      await saveCertification(tx, { actor, input, now });
      result.certifications += 1;
    }

    for (const row of DOC_INTELLECTUAL_PROPERTIES) {
      const found = await tx
        .select({ id: intellectualProperty.id })
        .from(intellectualProperty)
        .where(eq(intellectualProperty.registrationNo, row.registrationNo))
        .limit(1);
      if (found.length > 0) continue;
      await saveIntellectualProperty(tx, { actor, input: intellectualPropertySchema.parse({ ...row, expiresOn: "", showInBrochure: true }), now });
      result.intellectualProperties += 1;
    }

    for (const row of DOC_EXPORT_RECORDS) {
      const marker = row.note.slice(0, row.note.indexOf("]") + 1);
      const found = await tx.select({ id: exportRecord.id }).from(exportRecord).where(like(exportRecord.note, `${marker}%`)).limit(1);
      if (found.length > 0) continue;
      await saveExportRecord(tx, { actor, input: exportRecordSchema.parse({ ...row, showInBrochure: row.showInBrochure ?? true }), now });
      result.exportRecords += 1;
    }

    // 기본 시드의 [샘플] 행: 실제 자료와 함께 소개서에 나오지 않게 노출만 끈다.
    for (const h of await tx.select().from(companyHistory).where(and(like(companyHistory.title, SAMPLE), eq(companyHistory.showInBrochure, true)))) {
      const period = formatHistoryPeriod(h.eventDate, h.datePrecision);
      await saveHistory(tx, {
        actor,
        input: historySchema.parse({ id: h.id, period, title: h.title, description: h.description ?? "", showInBrochure: false, sortOrder: h.sortOrder }),
        now,
      });
      result.samplesHidden += 1;
    }
    for (const c of await tx.select().from(certification).where(and(like(certification.name, SAMPLE), eq(certification.showInBrochure, true)))) {
      const values = withoutTimestamps(c);
      await saveCertification(tx, { actor, input: { ...values, showInBrochure: false }, now });
      result.samplesHidden += 1;
    }
    for (const p of await tx
      .select()
      .from(intellectualProperty)
      .where(and(like(intellectualProperty.title, SAMPLE), eq(intellectualProperty.showInBrochure, true)))) {
      const values = withoutTimestamps(p);
      await saveIntellectualProperty(tx, { actor, input: { ...values, showInBrochure: false }, now });
      result.samplesHidden += 1;
    }
    for (const e of await tx.select().from(exhibition).where(and(like(exhibition.name, SAMPLE), eq(exhibition.showInBrochure, true)))) {
      const values = withoutTimestamps(e);
      await saveExhibition(tx, { actor, input: { ...values, showInBrochure: false }, now });
      result.samplesHidden += 1;
    }

    // [샘플] 품목·거래처(소개서의 "제품 소개"·"주요 거래처" 구역). 품목은 inventory, 거래처는 company 의 service 로 고친다.
    // saveItem 은 넘긴 바코드 목록으로 맞추므로(빠진 바코드는 지운다) 지금의 바코드를 그대로 넘긴다.
    for (const row of await tx.select().from(item).where(and(like(item.name, SAMPLE), eq(item.showInBrochure, true))).orderBy(asc(item.id))) {
      const barcodes = (await tx.select({ barcode: itemBarcode.barcode }).from(itemBarcode).where(eq(itemBarcode.itemId, row.id)).orderBy(asc(itemBarcode.id))).map(
        (b) => b.barcode,
      );
      await saveItem(tx, {
        actor,
        input: {
          id: row.id,
          code: row.code,
          name: row.name,
          itemType: row.itemType,
          category: row.category,
          unit: row.unit,
          spec: row.spec,
          storageCondition: row.storageCondition,
          safetyStock: row.safetyStock,
          shelfLifeDays: row.shelfLifeDays,
          showInBrochure: false,
          brochureText: row.brochureText,
          note: row.note,
          barcodes,
        },
        now,
      });
      result.samplesHidden += 1;
    }
    for (const row of await tx.select().from(partner).where(and(like(partner.name, SAMPLE), eq(partner.showInBrochure, true))).orderBy(asc(partner.id))) {
      await savePartner(tx, {
        actor,
        input: {
          id: row.id,
          code: row.code,
          name: row.name,
          region: row.region,
          isCustomer: row.isCustomer,
          isSupplier: row.isSupplier,
          currency: row.currency,
          country: row.country,
          bizRegNo: row.bizRegNo,
          ceoName: row.ceoName,
          address: row.address,
          contactName: row.contactName,
          phone: row.phone,
          email: row.email,
          showInBrochure: false,
          note: row.note,
        },
        now,
      });
      result.samplesHidden += 1;
    }

    // 조직 구역: 설정 값이 아직 없을 때만 끈다(기본 시드의 직원·부서·직무가 모두 [샘플] 이다). 사람이 정한 값은 덮지 않는다.
    if ((await getSetting<unknown>(BROCHURE_INCLUDE_ORG_KEY, tx)) === null) {
      await setBrochureIncludeOrg(tx, { actor, includeOrg: false });
      result.organization = "off";
    }

    // [샘플] 로고(시연 시드의 띠무늬 그림): 실제 사업자번호와 같은 문서에 지어낸 로고가 찍히지 않게 지운다. 사람이 올린 로고는 그대로 둔다.
    const logo = await getAttachment(LOGO_OWNER, tx);
    if (logo && logo.fileName.startsWith("[샘플]")) {
      result.sampleLogoRemoved = true;
      return removeCompanyLogo(tx, { actor });
    }
    return [];
  });
  await removeFiles(removedKeys);

  // 인증서 사본: 인증마다 따로(파일을 쓰므로 위 트랜잭션과 나눈다). 이미 사본이 있으면 그대로 둔다(다시 돌려도 파일이 쌓이지 않는다).
  if (dir) {
    for (const doc of DOC_CERTIFICATIONS) {
      const [row] = await db.select({ id: certification.id }).from(certification).where(eq(certification.certNo, doc.certNo)).limit(1);
      if (!row) continue;
      if (await getAttachment({ ownerTable: "certification", ownerId: row.id, kind: CERTIFICATE_KIND }, db)) continue;
      // 개인정보가 찍힌 사본: 원본은 올리지 않는다. 가린 사본이 폴더에 있으면 그것을, 없으면 사본 없이 둔다.
      const personal = doc.personalInfo !== undefined && !includePersonal;
      const source = personal ? doc.maskedFile : doc.file;
      const data = source ? await readFile(path.join(dir, source)).catch(() => null) : null;
      if (!source || !data) {
        if (personal) result.skippedPersonalFiles.push(`${doc.file} — ${doc.personalInfo}`);
        else result.missingFiles.push(doc.file);
        continue;
      }
      if (personal) result.maskedFiles.push(source);
      const file = { name: path.basename(source).normalize("NFC"), data: new Uint8Array(data) };
      const { replacedKeys } = await runUpload((written) =>
        db.transaction((tx) => setCertificateFile(tx, { actor, file, written, certificationId: row.id })),
      );
      await removeFiles(replacedKeys);
      result.certificateFiles += 1;
    }
  }

  return result;
}
