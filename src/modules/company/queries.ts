import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  certification,
  companyHistory,
  companyProfile,
  exhibition,
  exportRecord,
  intellectualProperty,
  item,
  partner,
  type PartnerRegion,
} from "@/db/schema";
import { diffDays } from "@/lib/clock";
import { getDb, type DbOrTx } from "@/lib/db";
import { getCompanyName } from "@/lib/settings";
import { getAttachment, listAttachments, type AttachmentOwner } from "@/lib/storage";
import { searchCondition, type ActiveFilter } from "@/modules/master/filters";

/** 첨부의 주인(스키마 주석의 규약) */
export const LOGO_OWNER: AttachmentOwner = { ownerTable: "company_profile", ownerId: 1, kind: "logo" };
export const CERTIFICATE_KIND = "certificate";
export const BROCHURE_PHOTO_KIND = "brochure_photo";

export const PARTNER_KIND_FILTERS = ["all", "customer", "supplier"] as const;
export type PartnerKindFilter = (typeof PARTNER_KIND_FILTERS)[number];

export type PartnerFilter = { q?: string; status?: ActiveFilter; kind?: PartnerKindFilter; region?: PartnerRegion | "all" };

/** 거래처 마스터 조회(/master). 금액 컬럼은 없다(거래처별 단가는 M5 의 partner_item_price). */
export async function searchPartners(filter: PartnerFilter = {}, db: DbOrTx = getDb()) {
  const conditions: (SQL | undefined)[] = [searchCondition(filter.q, [partner.code, partner.name])];
  if (filter.status === "active") conditions.push(eq(partner.isActive, true));
  if (filter.status === "inactive") conditions.push(eq(partner.isActive, false));
  if (filter.kind === "customer") conditions.push(eq(partner.isCustomer, true));
  if (filter.kind === "supplier") conditions.push(eq(partner.isSupplier, true));
  if (filter.region && filter.region !== "all") conditions.push(eq(partner.region, filter.region));
  return db
    .select({
      id: partner.id,
      code: partner.code,
      name: partner.name,
      region: partner.region,
      isCustomer: partner.isCustomer,
      isSupplier: partner.isSupplier,
      currency: partner.currency,
      country: partner.country,
      bizRegNo: partner.bizRegNo,
      ceoName: partner.ceoName,
      address: partner.address,
      contactName: partner.contactName,
      phone: partner.phone,
      email: partner.email,
      showInBrochure: partner.showInBrochure,
      note: partner.note,
      isActive: partner.isActive,
    })
    .from(partner)
    .where(and(...conditions))
    .orderBy(asc(partner.code));
}
export type PartnerRow = Awaited<ReturnType<typeof searchPartners>>[number];

// ───────────────────────── M1 회사정보 ─────────────────────────

/** 회사 기본현황(싱글턴) + 회사명(app_setting) + 로고. 행이 아직 없으면 빈 값으로 돌려준다. */
export async function getCompanyProfile(db: DbOrTx = getDb()) {
  const [companyName, rows, logo] = await Promise.all([
    getCompanyName(db),
    db
      .select({
        nameEn: companyProfile.nameEn,
        bizRegNo: companyProfile.bizRegNo,
        ceoName: companyProfile.ceoName,
        foundedOn: companyProfile.foundedOn,
        address: companyProfile.address,
        phone: companyProfile.phone,
        fax: companyProfile.fax,
        email: companyProfile.email,
        website: companyProfile.website,
        businessType: companyProfile.businessType,
        businessSummary: companyProfile.businessSummary,
        vision: companyProfile.vision,
      })
      .from(companyProfile)
      .where(eq(companyProfile.id, 1))
      .limit(1),
    getAttachment(LOGO_OWNER, db),
  ]);
  const profile = rows[0] ?? {
    nameEn: null,
    bizRegNo: null,
    ceoName: null,
    foundedOn: null,
    address: null,
    phone: null,
    fax: null,
    email: null,
    website: null,
    businessType: null,
    businessSummary: null,
    vision: null,
  };
  return { companyName, ...profile, logo };
}
export type CompanyProfileView = Awaited<ReturnType<typeof getCompanyProfile>>;

/** 연혁. 표시 순서 → 날짜(없는 것은 뒤) → 등록 순. */
export async function listHistory(db: DbOrTx = getDb()) {
  return db
    .select({
      id: companyHistory.id,
      eventDate: companyHistory.eventDate,
      datePrecision: companyHistory.datePrecision,
      title: companyHistory.title,
      description: companyHistory.description,
      showInBrochure: companyHistory.showInBrochure,
      sortOrder: companyHistory.sortOrder,
    })
    .from(companyHistory)
    .orderBy(asc(companyHistory.sortOrder), sql`${companyHistory.eventDate} asc nulls last`, asc(companyHistory.id));
}
export type HistoryRow = Awaited<ReturnType<typeof listHistory>>[number];

/** 인증 만료 "임박"으로 보는 남은 일수(이 일수 이내) */
export const CERT_EXPIRING_DAYS = 60;

export type CertExpiry =
  /** 만료일을 적지 않았다 */
  | { status: "none"; daysLeft: null }
  | { status: "valid" | "expiring" | "expired"; daysLeft: number };

/**
 * 인증의 유효 상태. 저장하지 않고 만료일과 기준일(asOf)로 계산한다.
 * 만료일 당일까지는 유효(daysLeft = 0 은 "오늘 만료"), 만료일이 지나면 expired.
 */
export function certExpiry(expiresOn: string | null, asOf: string): CertExpiry {
  if (!expiresOn) return { status: "none", daysLeft: null };
  const daysLeft = diffDays(asOf, expiresOn);
  if (daysLeft < 0) return { status: "expired", daysLeft };
  return { status: daysLeft <= CERT_EXPIRING_DAYS ? "expiring" : "valid", daysLeft };
}

/** 인증 목록 + 유효 상태(asOf 기준) + 인증서 사본. */
export async function listCertifications(asOf: string, db: DbOrTx = getDb()) {
  const rows = await db
    .select({
      id: certification.id,
      name: certification.name,
      category: certification.category,
      certNo: certification.certNo,
      issuer: certification.issuer,
      issuedOn: certification.issuedOn,
      expiresOn: certification.expiresOn,
      scope: certification.scope,
      showInBrochure: certification.showInBrochure,
      sortOrder: certification.sortOrder,
      note: certification.note,
    })
    .from(certification)
    .orderBy(asc(certification.sortOrder), asc(certification.id));
  const files = await listAttachments({ ownerTable: "certification", kind: CERTIFICATE_KIND, ownerIds: rows.map((r) => r.id) }, db);
  return rows.map((r) => ({ ...r, expiry: certExpiry(r.expiresOn, asOf), file: files.get(r.id) ?? null }));
}
export type CertificationRow = Awaited<ReturnType<typeof listCertifications>>[number];

/** 주의 필요 목록용: 만료가 임박했거나 이미 만료된 인증(만료일 빠른 순). */
export async function listCertificationsNeedingAttention(asOf: string, db: DbOrTx = getDb()) {
  return (await listCertifications(asOf, db))
    .filter((r) => r.expiry.status === "expiring" || r.expiry.status === "expired")
    .sort((a, b) => (a.expiry.daysLeft ?? 0) - (b.expiry.daysLeft ?? 0));
}

export async function listIntellectualProperties(db: DbOrTx = getDb()) {
  return db
    .select({
      id: intellectualProperty.id,
      ipType: intellectualProperty.ipType,
      title: intellectualProperty.title,
      applicationNo: intellectualProperty.applicationNo,
      registrationNo: intellectualProperty.registrationNo,
      country: intellectualProperty.country,
      appliedOn: intellectualProperty.appliedOn,
      registeredOn: intellectualProperty.registeredOn,
      expiresOn: intellectualProperty.expiresOn,
      status: intellectualProperty.status,
      showInBrochure: intellectualProperty.showInBrochure,
      sortOrder: intellectualProperty.sortOrder,
      note: intellectualProperty.note,
    })
    .from(intellectualProperty)
    .orderBy(asc(intellectualProperty.sortOrder), asc(intellectualProperty.id));
}
export type IntellectualPropertyRow = Awaited<ReturnType<typeof listIntellectualProperties>>[number];

export async function listExhibitions(db: DbOrTx = getDb()) {
  return db
    .select({
      id: exhibition.id,
      name: exhibition.name,
      region: exhibition.region,
      country: exhibition.country,
      city: exhibition.city,
      startOn: exhibition.startOn,
      endOn: exhibition.endOn,
      resultSummary: exhibition.resultSummary,
      showInBrochure: exhibition.showInBrochure,
      sortOrder: exhibition.sortOrder,
      note: exhibition.note,
    })
    .from(exhibition)
    .orderBy(asc(exhibition.sortOrder), sql`${exhibition.startOn} desc nulls last`, asc(exhibition.id));
}
export type ExhibitionRow = Awaited<ReturnType<typeof listExhibitions>>[number];

/**
 * 수출 실적(최근 연·월 먼저). 금액(amount, amountKrw)은 canViewAmount 가 false 면 null 로 돌려준다
 * (화면에서 숨기는 것이 아니라 조회에서 뺀다).
 */
export async function listExportRecords(options: { canViewAmount: boolean }, db: DbOrTx = getDb()) {
  const rows = await db
    .select({
      id: exportRecord.id,
      year: exportRecord.year,
      month: exportRecord.month,
      country: exportRecord.country,
      partnerId: exportRecord.partnerId,
      partnerName: partner.name,
      itemId: exportRecord.itemId,
      itemName: item.name,
      productDesc: exportRecord.productDesc,
      amount: exportRecord.amount,
      currency: exportRecord.currency,
      amountKrw: exportRecord.amountKrw,
      showInBrochure: exportRecord.showInBrochure,
      note: exportRecord.note,
    })
    .from(exportRecord)
    .leftJoin(partner, eq(exportRecord.partnerId, partner.id))
    .leftJoin(item, eq(exportRecord.itemId, item.id))
    .orderBy(desc(exportRecord.year), sql`${exportRecord.month} desc nulls first`, asc(exportRecord.id));
  return options.canViewAmount ? rows : rows.map((r) => ({ ...r, amount: null, amountKrw: null }));
}
export type ExportRecordRow = Awaited<ReturnType<typeof listExportRecords>>[number];

/** 수출 실적 폼의 거래처·품목 선택 목록(사용 중인 것만) */
export async function listExportFormOptions(db: DbOrTx = getDb()) {
  const [partners, items] = await Promise.all([
    db.select({ id: partner.id, name: partner.name }).from(partner).where(eq(partner.isActive, true)).orderBy(asc(partner.code)),
    db
      .select({ id: item.id, name: item.name })
      .from(item)
      .where(and(eq(item.isActive, true), inArray(item.itemType, ["finished", "semi"])))
      .orderBy(asc(item.code)),
  ]);
  return { partners, items };
}
export type ExportFormOptions = Awaited<ReturnType<typeof listExportFormOptions>>;

/**
 * 회사소개서 "제품 소개"에 나가는 품목(소개서 노출 + 사용 중) + 사진.
 * 노출 여부와 소개 문구는 기준정보의 품목에서 정한다(M0 의 saveItem). 여기서는 읽기만 한다.
 */
export async function listBrochureItems(db: DbOrTx = getDb()) {
  const rows = await db
    .select({ id: item.id, code: item.code, name: item.name, spec: item.spec, category: item.category, unit: item.unit, brochureText: item.brochureText })
    .from(item)
    .where(and(eq(item.showInBrochure, true), eq(item.isActive, true)))
    .orderBy(asc(item.code));
  const photos = await listAttachments({ ownerTable: "item", kind: BROCHURE_PHOTO_KIND, ownerIds: rows.map((r) => r.id) }, db);
  return rows.map((r) => ({ ...r, photo: photos.get(r.id) ?? null }));
}
export type BrochureItemRow = Awaited<ReturnType<typeof listBrochureItems>>[number];

/** 회사소개서 "주요 거래처"에 나가는 거래처(소개서 노출 + 사용 중). 기준정보의 거래처에서 정한다. */
export async function listBrochurePartners(db: DbOrTx = getDb()) {
  return db
    .select({ id: partner.id, code: partner.code, name: partner.name, region: partner.region, country: partner.country, isCustomer: partner.isCustomer, isSupplier: partner.isSupplier })
    .from(partner)
    .where(and(eq(partner.showInBrochure, true), eq(partner.isActive, true)))
    .orderBy(asc(partner.region), asc(partner.code));
}
export type BrochurePartnerRow = Awaited<ReturnType<typeof listBrochurePartners>>[number];
