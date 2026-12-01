import type { Db } from "@/lib/db";
import { seedBase, type SeedOptions } from "./base";
import { seedDemoCompany } from "./demo-company";
import { seedDemoWork } from "./demo-work";

/**
 * 시연용 시드. 기본 시드 위에 마일스톤별 시연 데이터를 얹는 자리다.
 * 각 마일스톤은 자기 모듈의 service 를 호출하는 함수를 DEMO_STEPS 에 추가한다(멱등하게).
 * 단계 함수는 이 파일에 길게 쓰지 않고 모듈 쪽 파일(예: src/db/seed/demo-company.ts)에 두고 여기서는 한 줄로 등록한다.
 * 병렬 작업 중에는 자기 갈래 표시 줄 아래에만 한 줄씩 추가한다(다른 갈래의 줄은 건드리지 않는다).
 */
export type DemoStep = { name: string; run: (db: Db, options: SeedOptions) => Promise<void> };

export const DEMO_STEPS: DemoStep[] = [
  // ── M1 회사정보·소개서 ──
  { name: "M1 회사 로고·제품 사진", run: seedDemoCompany },
  // ── M2 → M3 조직·업무 ──
  { name: "M3 최근 업무·업무지시·업무일지", run: seedDemoWork },
  // ── M4 재고 ──
];

export async function seedDemo(db: Db, options: SeedOptions): Promise<void> {
  await seedBase(db, options);
  for (const step of DEMO_STEPS) {
    await step.run(db, options);
  }
}
