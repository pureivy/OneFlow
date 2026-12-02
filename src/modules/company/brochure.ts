import { IMAGE_MIMES, type FileMime } from "@/lib/file-types";
import { getDb, type DbOrTx } from "@/lib/db";
import { formatAmount } from "@/lib/decimal";
import { getFile, sniffFileType } from "@/lib/storage";
import { getSetting } from "@/lib/settings";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { getOrgChart } from "@/modules/org/position-queries";
import { brochureGroupLayout, groupByBrochureCategory, type BrochureGroupLayout } from "./brochure-groups";
import {
  getCompanyProfile,
  listBrochureItems,
  listBrochurePartners,
  listCertifications,
  listExhibitions,
  listExportRecords,
  listHistory,
  listIntellectualProperties,
} from "./queries";
import { IP_STATUS_LABELS, IP_TYPE_LABELS } from "./validators";

/**
 * 회사소개서 데이터 조립. 렌더러(src/pdf/CompanyProfile.tsx)와 분리된 순수 데이터다.
 *
 * - 저장본이 없다. 부를 때마다 현재 DB 에서 만든다.
 * - 행마다의 "소개서 노출"이 켜진 것만 담는다. 품목·거래처는 사용 중인 것만.
 * - 만료된 인증(만료일 < asOf)은 뺀다.
 * - 금액(수출 실적)은 canViewAmount 가 true 일 때만 담는다(false 면 null).
 * - 조직(부서·직무·현재 담당자)은 별도 입력이 없다. 조직도(getOrgChart)에서 그대로 읽고, 공석 직무와 사용 중지 부서·직무는 뺀다.
 *   담는 것은 부서·직무·이름·직위뿐이다(직원의 전화·이메일은 밖으로 나가는 문서에 넣지 않는다).
 *   `app_setting.brochure_include_org` 가 false 면 구역을 통째로 뺀다(기본 포함).
 * - 제품은 분류(item.category)별 묶음으로 담는다. 묶는 규칙은 brochure-groups.ts 의 groupByBrochureCategory.
 *   묶음마다 배치(layout)를 함께 담는다 — 모든 제품에 사진·소개 문구가 없는 묶음만 2단(brochureGroupLayout).
 * - 그림은 저장소 키만 담는다. 파일 읽기는 loadBrochureImages 가 한다.
 * - 표시용 글자(날짜·구분 이름)는 여기서 만든다. 렌더러는 받은 글자를 그대로 찍는다.
 */
export type BrochureImageRef = { storageKey: string };

export type BrochureProduct = { name: string; spec: string | null; text: string | null; photo: BrochureImageRef | null };

export type BrochureData = {
  companyName: string;
  /** 작성 기준일 "YYYY-MM-DD" */
  asOf: string;
  nameEn: string | null;
  businessType: string | null;
  logo: BrochureImageRef | null;
  /** 회사 개요 표(값이 있는 항목만) */
  overview: { label: string; value: string }[];
  businessSummary: string | null;
  vision: string | null;
  history: { period: string; title: string; description: string | null }[];
  certifications: { name: string; category: string | null; certNo: string | null; issuer: string | null; period: string; scope: string | null }[];
  intellectualProperties: { type: string; title: string; number: string | null; country: string | null; status: string; date: string }[];
  exhibitions: { name: string; place: string; period: string; resultSummary: string | null }[];
  /** amount 는 금액 권한이 없으면 null */
  exports: { period: string; country: string | null; product: string | null; partner: string | null; amount: string | null }[];
  /** 수출 실적에 금액 열을 찍을지(금액 권한이 있고 금액이 하나라도 있을 때) */
  showExportAmount: boolean;
  /**
   * 제품 소개: 분류별 묶음(순서 = 품목 코드 순으로 훑을 때 그 분류가 처음 나온 순서, 묶음 안은 코드 순).
   * category 가 null 인 묶음은 "분류가 하나도 없을 때"의 묶음 1개뿐이고 소제목 없이 찍는다.
   * layout 은 brochure-groups.ts 의 brochureGroupLayout 이 정한다(모든 제품에 사진·소개 문구가 없으면 compact = 2단).
   */
  productGroups: { category: string | null; layout: BrochureGroupLayout; products: BrochureProduct[] }[];
  partners: { region: string; names: string[] }[];
  /** 조직 및 부서별 담당자. role 은 부서장 직무일 때 "부서장" */
  organization: { department: string; position: string; role: string | null; holder: string; jobTitle: string | null }[];
};

export { BROCHURE_OTHER_CATEGORY, brochureGroupLayout, groupByBrochureCategory, type BrochureGroupLayout } from "./brochure-groups";

/** 회사소개서에 조직(부서별 담당자) 구역을 넣을지. 값이 없으면 넣는다. */
export const BROCHURE_INCLUDE_ORG_KEY = "brochure_include_org";

export async function getBrochureIncludeOrg(db: DbOrTx = getDb()): Promise<boolean> {
  return (await getSetting<unknown>(BROCHURE_INCLUDE_ORG_KEY, db)) !== false;
}

/** "2020-03-15" → "2020. 03. 15" */
export function formatDotDate(date: string | null): string {
  return date ? date.replaceAll("-", ". ") : "";
}

function formatRange(from: string | null, to: string | null): string {
  if (from && to) return from === to ? formatDotDate(from) : `${formatDotDate(from)} ~ ${formatDotDate(to)}`;
  if (from) return `${formatDotDate(from)} ~`;
  if (to) return `~ ${formatDotDate(to)}`;
  return "";
}

/**
 * 수출 실적의 금액 칸. 외화 줄에 원화 금액이 적혀 있으면 괄호로 함께 찍는다(통화가 섞인 표에서 줄끼리 견줄 수 있게).
 * 원화 금액이 없는 줄은 외화만 찍는다 — 환산해서 만들지 않는다. 원화 줄은 한 번만 찍는다.
 */
export function formatExportAmount(amount: string | null, currency: string, amountKrw: string | null): string | null {
  if (amount === null) return null;
  const main = `${currency} ${formatAmount(amount)}`;
  return currency !== "KRW" && amountKrw !== null ? `${main} (KRW ${formatAmount(amountKrw)})` : main;
}

function formatHistoryDate(eventDate: string | null, precision: "year" | "month" | "day"): string {
  if (!eventDate) return "";
  if (precision === "year") return eventDate.slice(0, 4);
  if (precision === "month") return formatDotDate(eventDate.slice(0, 7));
  return formatDotDate(eventDate);
}

export async function getBrochureData(options: { asOf: string; canViewAmount: boolean }, db: DbOrTx = getDb()): Promise<BrochureData> {
  const { asOf, canViewAmount } = options;
  const [profile, history, certifications, ips, exhibitions, exports, items, partners, includeOrg] = await Promise.all([
    getCompanyProfile(db),
    listHistory(db),
    listCertifications(asOf, db),
    listIntellectualProperties(db),
    listExhibitions(db),
    listExportRecords({ canViewAmount }, db),
    listBrochureItems(db),
    listBrochurePartners(db),
    getBrochureIncludeOrg(db),
  ]);
  const organization = includeOrg
    ? (await getOrgChart({}, db)).flatMap((d) =>
        d.positions.flatMap((p) =>
          p.holder ? [{ department: d.name, position: p.name, role: p.isHead ? "부서장" : null, holder: p.holder.name, jobTitle: p.holder.jobTitle }] : [],
        ),
      )
    : [];

  const overview = [
    { label: "회사명", value: profile.companyName },
    { label: "영문명", value: profile.nameEn },
    { label: "대표자", value: profile.ceoName },
    { label: "사업자등록번호", value: profile.bizRegNo },
    { label: "설립일", value: formatDotDate(profile.foundedOn) },
    { label: "업종", value: profile.businessType },
    { label: "주소", value: profile.address },
    { label: "전화", value: profile.phone },
    { label: "팩스", value: profile.fax },
    { label: "이메일", value: profile.email },
    { label: "홈페이지", value: profile.website },
  ].filter((row): row is { label: string; value: string } => typeof row.value === "string" && row.value.trim() !== "");

  const shownExports = exports.filter((r) => r.showInBrochure);
  const partnerGroups = (["domestic", "overseas"] as const)
    .map((region) => ({ region: PARTNER_REGION_LABELS[region], names: partners.filter((p) => p.region === region).map((p) => p.name) }))
    .filter((group) => group.names.length > 0);

  return {
    companyName: profile.companyName,
    asOf,
    nameEn: profile.nameEn,
    businessType: profile.businessType,
    logo: profile.logo ? { storageKey: profile.logo.storageKey } : null,
    overview,
    businessSummary: profile.businessSummary,
    vision: profile.vision,
    history: history
      .filter((r) => r.showInBrochure)
      .map((r) => ({ period: formatHistoryDate(r.eventDate, r.datePrecision), title: r.title, description: r.description })),
    certifications: certifications
      .filter((r) => r.showInBrochure && r.expiry.status !== "expired")
      .map((r) => ({
        name: r.name,
        category: r.category,
        certNo: r.certNo,
        issuer: r.issuer,
        period: formatRange(r.issuedOn, r.expiresOn),
        scope: r.scope,
      })),
    intellectualProperties: ips
      .filter((r) => r.showInBrochure)
      .map((r) => ({
        type: IP_TYPE_LABELS[r.ipType],
        title: r.title,
        number: r.registrationNo ?? r.applicationNo,
        country: r.country,
        status: IP_STATUS_LABELS[r.status],
        date: formatDotDate(r.registeredOn ?? r.appliedOn),
      })),
    exhibitions: exhibitions
      .filter((r) => r.showInBrochure)
      .map((r) => ({
        name: r.name,
        place: [PARTNER_REGION_LABELS[r.region], r.country, r.city].filter(Boolean).join(" · "),
        period: formatRange(r.startOn, r.endOn),
        resultSummary: r.resultSummary,
      })),
    exports: shownExports.map((r) => ({
      period: r.month === null ? `${r.year}년` : `${r.year}년 ${r.month}월`,
      country: r.country,
      product: r.itemName ?? r.productDesc,
      partner: r.partnerName,
      amount: formatExportAmount(r.amount, r.currency, r.amountKrw),
    })),
    showExportAmount: canViewAmount && shownExports.some((r) => r.amount !== null),
    productGroups: groupByBrochureCategory(items).map((group) => {
      const products = group.items.map((r) => ({
        name: r.name,
        spec: r.spec,
        text: r.brochureText,
        photo: r.photo ? { storageKey: r.photo.storageKey } : null,
      }));
      return { category: group.category, layout: brochureGroupLayout(products), products };
    }),
    partners: partnerGroups,
    organization,
  };
}

/** 렌더러에 넘기는 그림: 저장소 키 → 바이트. 형식은 파일 내용으로 다시 판별한다. */
export type BrochureImages = Record<string, { data: Buffer; format: "png" | "jpg" }>;

const IMAGE_FORMATS: Partial<Record<FileMime, "png" | "jpg">> = { "image/png": "png", "image/jpeg": "jpg" };

/** 소개서에 쓰인 그림 파일을 읽는다. 파일이 없거나 그림이 아니면 건너뛴다(그 그림만 빠지고 소개서는 만들어진다). */
export async function loadBrochureImages(data: BrochureData): Promise<BrochureImages> {
  const keys = [data.logo, ...data.productGroups.flatMap((group) => group.products.map((p) => p.photo))].filter((ref): ref is BrochureImageRef => ref !== null).map((ref) => ref.storageKey);
  const out: BrochureImages = {};
  for (const key of new Set(keys)) {
    const bytes = await getFile(key);
    if (!bytes) continue;
    const mime = sniffFileType(bytes);
    const format = mime && IMAGE_MIMES.includes(mime) ? IMAGE_FORMATS[mime] : undefined;
    if (format) out[key] = { data: bytes, format };
  }
  return out;
}
