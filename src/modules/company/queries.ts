import { and, asc, eq, type SQL } from "drizzle-orm";
import { partner, type PartnerRegion } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { searchCondition, type ActiveFilter } from "@/modules/master/filters";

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
