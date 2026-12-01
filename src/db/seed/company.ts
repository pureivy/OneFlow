import { eq } from "drizzle-orm";
import { certification, companyHistory, companyProfile, exhibition, intellectualProperty, type IpStatus, type IpType } from "@/db/schema";
import type { Tx } from "@/lib/db";

/**
 * 기본 시드 — 회사정보(M1 갈래 구역). base.ts 의 seedInTx 가 같은 트랜잭션에서 부른다.
 *
 * - 멱등: 이름(제목)으로 찾아 없을 때만 넣는다. 이미 있는 행은 건드리지 않는다(화면에서 고친 값을 덮지 않는다).
 * - 전부 [샘플] 이다. 연도·날짜·인증번호·등록번호처럼 사실로 읽힐 값은 넣지 않는다(그래서 날짜·번호 컬럼이 비어 있다).
 *   같은 이유로 수출 실적(export_record, 연도 필수)은 시드하지 않는다.
 * - 회사명은 여기가 아니라 app_setting.company_name 이다(base.ts).
 */
export const SEED_COMPANY_PROFILE = {
  nameEn: "[Sample] Company Name",
  businessType: "[샘플] 업종",
  businessSummary:
    "[샘플] 사업 소개 문구입니다. 회사가 무엇을 만들고 누구에게 공급하는지 두세 문장으로 적습니다.\n[샘플] 둘째 문단입니다. 줄을 바꾸면 회사소개서에서 문단이 나뉩니다.",
  vision: "[샘플] 비전 문구",
};

export const SEED_COMPANY_HISTORY = [
  { title: "[샘플] 연혁 항목 1", description: "[샘플] 연혁 설명", sortOrder: 1 },
  { title: "[샘플] 연혁 항목 2", description: null, sortOrder: 2 },
  { title: "[샘플] 연혁 항목 3", description: "[샘플] 소개서에 내보내지 않는 항목", sortOrder: 3, showInBrochure: false },
];

export const SEED_CERTIFICATIONS = [
  { name: "[샘플] 인증 1", category: "[샘플] 분류", issuer: "[샘플] 인증기관", scope: "[샘플] 인증 범위", sortOrder: 1 },
  { name: "[샘플] 인증 2", category: "[샘플] 분류", issuer: null, scope: null, sortOrder: 2 },
];

export const SEED_INTELLECTUAL_PROPERTIES: { title: string; ipType: IpType; status: IpStatus; sortOrder: number }[] = [
  { title: "[샘플] 상표 1", ipType: "trademark", status: "applied", sortOrder: 1 },
  { title: "[샘플] 특허 1", ipType: "patent", status: "registered", sortOrder: 2 },
];

export const SEED_EXHIBITIONS = [
  { name: "[샘플] 전시회 1", region: "domestic" as const, city: null, resultSummary: "[샘플] 참가 결과 요약", sortOrder: 1 },
  { name: "[샘플] 해외 전시회 2", region: "overseas" as const, city: "[샘플] 도시", resultSummary: null, sortOrder: 2 },
];

export async function seedCompany(tx: Tx): Promise<void> {
  await tx.insert(companyProfile).values({ id: 1, ...SEED_COMPANY_PROFILE }).onConflictDoNothing({ target: companyProfile.id });

  for (const row of SEED_COMPANY_HISTORY) {
    const existing = await tx.select({ id: companyHistory.id }).from(companyHistory).where(eq(companyHistory.title, row.title)).limit(1);
    if (existing.length === 0) await tx.insert(companyHistory).values(row);
  }
  for (const row of SEED_CERTIFICATIONS) {
    const existing = await tx.select({ id: certification.id }).from(certification).where(eq(certification.name, row.name)).limit(1);
    if (existing.length === 0) await tx.insert(certification).values(row);
  }
  for (const row of SEED_INTELLECTUAL_PROPERTIES) {
    const existing = await tx
      .select({ id: intellectualProperty.id })
      .from(intellectualProperty)
      .where(eq(intellectualProperty.title, row.title))
      .limit(1);
    if (existing.length === 0) await tx.insert(intellectualProperty).values(row);
  }
  for (const row of SEED_EXHIBITIONS) {
    const existing = await tx.select({ id: exhibition.id }).from(exhibition).where(eq(exhibition.name, row.name)).limit(1);
    if (existing.length === 0) await tx.insert(exhibition).values(row);
  }
}
