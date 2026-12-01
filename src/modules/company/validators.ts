import { z } from "zod";
import { IP_STATUSES, IP_TYPES, PARTNER_REGIONS, type DatePrecision, type IpStatus, type IpType } from "@/db/schema";
import { parseDecimal, toAmount } from "@/lib/decimal";
import { checkbox, codeText, optionalDate, optionalEmail, optionalId, optionalText, requiredId, requiredText } from "@/modules/master/validators";

export const partnerSchema = z
  .object({
    id: optionalId,
    code: codeText("거래처 코드를 입력해 주세요."),
    name: requiredText(100, "거래처명을 입력해 주세요."),
    region: z.enum(PARTNER_REGIONS, { error: "국내·해외 구분을 선택해 주세요." }),
    isCustomer: checkbox,
    isSupplier: checkbox,
    currency: z
      .string({ error: "통화를 입력해 주세요." })
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, "통화는 영문 3자리 코드로 입력해 주세요(예: KRW, USD)."),
    country: optionalText(50),
    bizRegNo: optionalText(30),
    ceoName: optionalText(50),
    address: optionalText(200),
    contactName: optionalText(50),
    phone: optionalText(30),
    email: optionalEmail,
    showInBrochure: checkbox,
    note: optionalText(500),
  })
  .refine((v) => v.isCustomer || v.isSupplier, {
    path: ["isCustomer"],
    message: "매출처와 매입처 중 하나 이상을 선택해 주세요.",
  });
export type PartnerInput = z.infer<typeof partnerSchema>;

// ───────────────────────── M1 회사정보 ─────────────────────────

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** 표시 순서(작은 수가 먼저). 비우면 0. */
const sortOrder = z.preprocess(
  blankToUndefined,
  z.coerce.number({ error: "숫자로 입력해 주세요." }).int("정수로 입력해 주세요.").min(0, "0 이상으로 입력해 주세요.").max(9999, "9999 이하로 입력해 주세요.").default(0),
);

/** 금액(문자열). 비우면 null. 음수·숫자 아님은 오류. numeric(16,2) 에 맞춰 소수 둘째 자리로 저장한다. */
const optionalAmount = z
  .preprocess(blankToUndefined, z.string().trim().optional())
  .transform((v, ctx) => {
    if (v === undefined) return null;
    const parsed = parseDecimal(v.replace(/,/g, ""));
    if (parsed === null || parsed.lt(0)) {
      ctx.addIssue({ code: "custom", message: "0 이상의 숫자로 입력해 주세요." });
      return z.NEVER;
    }
    if (parsed.gte("100000000000000")) {
      ctx.addIssue({ code: "custom", message: "금액이 너무 큽니다." });
      return z.NEVER;
    }
    return toAmount(parsed);
  });

export const companyProfileSchema = z.object({
  companyName: requiredText(100, "회사명을 입력해 주세요."),
  nameEn: optionalText(100),
  bizRegNo: optionalText(30),
  ceoName: optionalText(50),
  foundedOn: optionalDate,
  address: optionalText(200),
  phone: optionalText(30),
  fax: optionalText(30),
  email: optionalEmail,
  website: optionalText(200),
  businessType: optionalText(100),
  businessSummary: optionalText(3000),
  vision: optionalText(1000),
});
export type CompanyProfileInput = z.infer<typeof companyProfileSchema>;

/**
 * 연혁의 시기: "2020", "2020-03", "2020-03-15" 중 하나로 받는다. 비우면 날짜 없음.
 * 저장은 그 해·그 달의 1일 + date_precision.
 */
export function parseHistoryPeriod(text: string): { eventDate: string; datePrecision: DatePrecision } | null {
  const m = /^(\d{4})(?:[-./](\d{1,2})(?:[-./](\d{1,2}))?)?$/.exec(text.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = m[2] === undefined ? 1 : Number(m[2]);
  const day = m[3] === undefined ? 1 : Number(m[3]);
  if (year < 1900 || year > 2999) return null;
  const eventDate = `${m[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const d = new Date(`${eventDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== eventDate) return null;
  return { eventDate, datePrecision: m[3] !== undefined ? "day" : m[2] !== undefined ? "month" : "year" };
}

/** 저장된 연혁 날짜 → 입력 칸·화면에 보일 글자("2020", "2020-03", "2020-03-15"). 날짜가 없으면 빈 문자열. */
export function formatHistoryPeriod(eventDate: string | null, datePrecision: DatePrecision): string {
  if (!eventDate) return "";
  return datePrecision === "year" ? eventDate.slice(0, 4) : datePrecision === "month" ? eventDate.slice(0, 7) : eventDate;
}

export const historySchema = z
  .object({
    id: optionalId,
    period: z.preprocess(blankToUndefined, z.string().trim().max(20).optional()),
    title: requiredText(200, "내용을 입력해 주세요."),
    description: optionalText(1000),
    showInBrochure: checkbox,
    sortOrder,
  })
  .transform((v, ctx) => {
    const { period, ...rest } = v;
    if (period === undefined) return { ...rest, eventDate: null, datePrecision: "month" as DatePrecision };
    const parsed = parseHistoryPeriod(period);
    if (!parsed) {
      ctx.addIssue({ code: "custom", path: ["period"], message: "연도(2020), 연-월(2020-03), 연-월-일(2020-03-15) 중 하나로 입력해 주세요." });
      return z.NEVER;
    }
    return { ...rest, ...parsed };
  });
export type HistoryInput = z.infer<typeof historySchema>;

export const certificationSchema = z
  .object({
    id: optionalId,
    name: requiredText(100, "인증명을 입력해 주세요."),
    category: optionalText(50),
    certNo: optionalText(100),
    issuer: optionalText(100),
    issuedOn: optionalDate,
    expiresOn: optionalDate,
    scope: optionalText(500),
    showInBrochure: checkbox,
    sortOrder,
    note: optionalText(500),
  })
  .refine((v) => !v.issuedOn || !v.expiresOn || v.expiresOn >= v.issuedOn, {
    path: ["expiresOn"],
    message: "유효기간 만료일은 취득일보다 빠를 수 없습니다.",
  });
export type CertificationInput = z.infer<typeof certificationSchema>;

export const intellectualPropertySchema = z.object({
  id: optionalId,
  ipType: z.enum(IP_TYPES, { error: "구분을 선택해 주세요." }),
  title: requiredText(200, "명칭을 입력해 주세요."),
  applicationNo: optionalText(100),
  registrationNo: optionalText(100),
  country: optionalText(50),
  appliedOn: optionalDate,
  registeredOn: optionalDate,
  expiresOn: optionalDate,
  status: z.enum(IP_STATUSES, { error: "상태를 선택해 주세요." }),
  showInBrochure: checkbox,
  sortOrder,
  note: optionalText(500),
});
export type IntellectualPropertyInput = z.infer<typeof intellectualPropertySchema>;

export const exhibitionSchema = z
  .object({
    id: optionalId,
    name: requiredText(200, "전시회명을 입력해 주세요."),
    region: z.enum(PARTNER_REGIONS, { error: "국내·해외 구분을 선택해 주세요." }),
    country: optionalText(50),
    city: optionalText(50),
    startOn: optionalDate,
    endOn: optionalDate,
    resultSummary: optionalText(1000),
    showInBrochure: checkbox,
    sortOrder,
    note: optionalText(500),
  })
  .refine((v) => !v.startOn || !v.endOn || v.endOn >= v.startOn, {
    path: ["endOn"],
    message: "종료일은 시작일보다 빠를 수 없습니다.",
  });
export type ExhibitionInput = z.infer<typeof exhibitionSchema>;

export const exportRecordSchema = z.object({
  id: optionalId,
  year: z.preprocess(
    blankToUndefined,
    z.coerce.number({ error: "연도를 입력해 주세요." }).int("연도를 숫자 4자리로 입력해 주세요.").min(1900, "연도를 확인해 주세요.").max(2999, "연도를 확인해 주세요."),
  ),
  /** 비우면 연간 실적 */
  month: z
    .preprocess(blankToUndefined, z.coerce.number({ error: "월을 선택해 주세요." }).int().min(1, "월을 확인해 주세요.").max(12, "월을 확인해 주세요.").optional())
    .transform((v) => v ?? null),
  country: optionalText(50),
  partnerId: optionalId.transform((v) => v ?? null),
  itemId: optionalId.transform((v) => v ?? null),
  productDesc: optionalText(200),
  amount: optionalAmount,
  currency: z
    .string({ error: "통화를 입력해 주세요." })
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "통화는 영문 3자리 코드로 입력해 주세요(예: USD)."),
  amountKrw: optionalAmount,
  showInBrochure: checkbox,
  note: optionalText(500),
});
export type ExportRecordInput = z.infer<typeof exportRecordSchema>;

/** 삭제 폼 */
export const deleteSchema = z.object({ id: requiredId("대상을 찾을 수 없습니다.") });

/** 회사소개서 구성: 조직(부서별 담당자) 구역 포함 여부 */
export const brochureOptionsSchema = z.object({ includeOrg: checkbox });

/** 받을 값이 없는 액션(로고 지우기)의 입력. 액션의 순서(권한 → 검증)를 다른 액션과 같게 두려고 쓴다. */
export const noInputSchema = z.object({});

/** 첨부(인증서 사본·제품 사진) 올리기·지우기 폼의 대상 */
export const ownerIdSchema = z.object({ id: requiredId("대상을 찾을 수 없습니다.") });

// 화면 표시용 이름
export const IP_TYPE_LABELS: Record<IpType, string> = { patent: "특허", trademark: "상표", design: "디자인", utility_model: "실용신안" };
export const IP_STATUS_LABELS: Record<IpStatus, string> = { applied: "출원", registered: "등록", expired: "만료", abandoned: "포기" };
