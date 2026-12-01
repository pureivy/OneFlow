import { and, eq, isNull } from "drizzle-orm";
import { qcCheck, type QcCheckType } from "@/db/schema";
import type { Tx } from "@/lib/db";

/**
 * 기본 시드 — 생산·품질(M6 → M7 갈래 구역). base.ts 의 seedInTx 가 품목·BOM 을 만든 뒤 같은 트랜잭션에서 부른다.
 *
 * - 품질 점검 항목 3건(전 품목 공통, 유형별 1건씩). 실제 점검 기준처럼 읽힐 이름·수치를 쓰지 않는다
 *   (범위 0~10 은 유형을 보여 주기 위한 자리 값이다). 실제 항목은 회사 자료를 받은 뒤 화면에서 고친다.
 * - 생산지시·실적은 시드하지 않는다(시연용은 demo.ts 의 단계가 service 로 만든다).
 * - 멱등: 전 품목 공통 항목을 label 로 찾아 없을 때만 넣는다. 이미 있는 행은 건드리지 않는다.
 */
export const SEED_QC_CHECKS: {
  label: string;
  checkType: QcCheckType;
  minValue: string | null;
  maxValue: string | null;
  isRequired: boolean;
  sortOrder: number;
}[] = [
  { label: "[샘플] 점검항목 1", checkType: "range", minValue: "0.000", maxValue: "10.000", isRequired: true, sortOrder: 1 },
  { label: "[샘플] 점검항목 2", checkType: "yes_no", minValue: null, maxValue: null, isRequired: true, sortOrder: 2 },
  { label: "[샘플] 점검항목 3", checkType: "text", minValue: null, maxValue: null, isRequired: false, sortOrder: 3 },
];

export async function seedProduction(tx: Tx): Promise<void> {
  for (const check of SEED_QC_CHECKS) {
    const existing = await tx
      .select({ id: qcCheck.id })
      .from(qcCheck)
      .where(and(isNull(qcCheck.itemId), eq(qcCheck.label, check.label)))
      .limit(1);
    if (existing.length > 0) continue;
    await tx.insert(qcCheck).values({ itemId: null, ...check });
  }
}
