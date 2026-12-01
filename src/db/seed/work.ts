import { and, eq } from "drizzle-orm";
import { department, manual, manualVersion, position, positionDuty, recurringTaskTemplate, type RecurringFrequency } from "@/db/schema";
import type { Tx } from "@/lib/db";

/**
 * 기본 시드 — 조직·업무(M2 → M3 갈래 구역). base.ts 의 seedInTx 가 부서·직무·배정을 만든 뒤 같은 트랜잭션에서 부른다.
 *
 * - 멱등: (직무, 제목)·(부서 또는 직무, 제목)으로 찾아 없을 때만 넣는다. 이미 있는 행은 건드리지 않는다.
 * - 전부 [샘플] 이다.
 * - 업무(task)는 시드하지 않는다. 정기업무는 템플릿에서 ensureDailyJobs 가 만들고, 시연용 업무는 demo.ts 의 단계가 service 로 만든다.
 * - 정기업무 템플릿(M3)은 매일·매주 화요일·매월 1일 한 건씩이다. 시작일은 직무 배정 시작일(SeedOptions.startedOn)과 같다.
 */
const DEPARTMENT_LABELS: [string, string][] = [
  ["10", "영업"],
  ["20", "생산"],
  ["30", "물류"],
  ["40", "관리"],
];

/** 직무(부서장 직무 P○○-00, 담당 직무 P○○-01)마다 업무분장 항목 2개. 내용은 전부 자리만 채운 [샘플] 이다. */
export const SEED_POSITION_DUTIES: { positionCode: string; title: string; description: string; sortOrder: number }[] = DEPARTMENT_LABELS.flatMap(
  ([no, label]) => [
    { positionCode: `P${no}-00`, title: `[샘플] ${label}팀 업무 총괄`, description: "[샘플] 업무분장 설명", sortOrder: 1 },
    { positionCode: `P${no}-00`, title: `[샘플] ${label}팀 업무 점검·보고`, description: "[샘플] 업무분장 설명", sortOrder: 2 },
    { positionCode: `P${no}-01`, title: `[샘플] ${label} 업무분장 항목 1`, description: "[샘플] 업무분장 설명", sortOrder: 1 },
    { positionCode: `P${no}-01`, title: `[샘플] ${label} 업무분장 항목 2`, description: "[샘플] 업무분장 설명", sortOrder: 2 },
  ],
);

/** 직무 매뉴얼(positionCode) 또는 부서 공통 매뉴얼(departmentCode) 중 하나만 적는다. 부서마다 담당 직무 매뉴얼 1건 + 부서 공통 1건. */
export const SEED_MANUALS: { positionCode?: string; departmentCode?: string; title: string; content: string }[] = DEPARTMENT_LABELS.flatMap(
  ([no, label]) => [
    { positionCode: `P${no}-01`, title: `[샘플] ${label} 담당 매뉴얼`, content: "[샘플] 매뉴얼 본문\n\n1. [샘플] 첫 번째 절차\n2. [샘플] 두 번째 절차" },
    { departmentCode: `D${no}`, title: `[샘플] ${label}팀 공통 매뉴얼`, content: "[샘플] 매뉴얼 본문\n\n- [샘플] 부서 공통 안내" },
  ],
);

/** 정기업무 템플릿: 매일(생산 담당) · 매주 화요일(물류 담당) · 매월 1일(관리 담당). weekday 는 0=일 … 6=토. */
export const SEED_RECURRING_TEMPLATES: {
  positionCode: string;
  title: string;
  description: string;
  frequency: RecurringFrequency;
  weekday: number | null;
  monthDay: number | null;
}[] = [
  { positionCode: "P20-01", title: "[샘플] 작업 전 점검 기록", description: "[샘플] 매일 하는 정기업무", frequency: "daily", weekday: null, monthDay: null },
  { positionCode: "P30-01", title: "[샘플] 주간 재고 점검", description: "[샘플] 매주 화요일에 하는 정기업무", frequency: "weekly", weekday: 2, monthDay: null },
  { positionCode: "P40-01", title: "[샘플] 월간 마감 보고", description: "[샘플] 매월 1일에 하는 정기업무", frequency: "monthly", weekday: null, monthDay: 1 },
];

export async function seedWork(tx: Tx, options: { startedOn: string }): Promise<void> {
  const positions = await tx.select({ id: position.id, code: position.code }).from(position);
  const positionIds = new Map(positions.map((p) => [p.code, p.id]));
  const departments = await tx.select({ id: department.id, code: department.code }).from(department);
  const departmentIds = new Map(departments.map((d) => [d.code, d.id]));

  for (const duty of SEED_POSITION_DUTIES) {
    const positionId = positionIds.get(duty.positionCode);
    if (positionId === undefined) throw new Error(`시드 직무가 없습니다: ${duty.positionCode}`);
    const existing = await tx
      .select({ id: positionDuty.id })
      .from(positionDuty)
      .where(and(eq(positionDuty.positionId, positionId), eq(positionDuty.title, duty.title)))
      .limit(1);
    if (existing.length === 0) {
      await tx.insert(positionDuty).values({ positionId, title: duty.title, description: duty.description, sortOrder: duty.sortOrder });
    }
  }

  for (const m of SEED_MANUALS) {
    const positionId = m.positionCode ? positionIds.get(m.positionCode) : undefined;
    const departmentId = m.departmentCode ? departmentIds.get(m.departmentCode) : undefined;
    if ((positionId === undefined) === (departmentId === undefined)) {
      throw new Error(`시드 매뉴얼의 직무·부서를 찾을 수 없습니다: ${m.title}`);
    }
    const owner = positionId !== undefined ? eq(manual.positionId, positionId) : eq(manual.departmentId, departmentId!);
    const existing = await tx.select({ id: manual.id }).from(manual).where(and(owner, eq(manual.title, m.title))).limit(1);
    if (existing.length > 0) continue;
    const [row] = await tx
      .insert(manual)
      .values({ positionId: positionId ?? null, departmentId: departmentId ?? null, title: m.title })
      .returning({ id: manual.id });
    await tx.insert(manualVersion).values({ manualId: row.id, versionNo: 1, content: m.content, changeNote: "[샘플] 최초 작성" });
  }

  for (const t of SEED_RECURRING_TEMPLATES) {
    const positionId = positionIds.get(t.positionCode);
    if (positionId === undefined) throw new Error(`시드 직무가 없습니다: ${t.positionCode}`);
    const existing = await tx
      .select({ id: recurringTaskTemplate.id })
      .from(recurringTaskTemplate)
      .where(and(eq(recurringTaskTemplate.positionId, positionId), eq(recurringTaskTemplate.title, t.title)))
      .limit(1);
    if (existing.length > 0) continue;
    await tx.insert(recurringTaskTemplate).values({
      positionId,
      title: t.title,
      description: t.description,
      frequency: t.frequency,
      weekday: t.weekday,
      monthDay: t.monthDay,
      startOn: options.startedOn,
    });
  }
}
