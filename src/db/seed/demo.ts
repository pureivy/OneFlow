import type { Db } from "@/lib/db";
import { seedBase, type SeedOptions } from "./base";

/**
 * 시연용 시드. 기본 시드 위에 마일스톤별 시연 데이터를 얹는 자리다.
 * 각 마일스톤은 자기 모듈의 service 를 호출하는 함수를 DEMO_STEPS 에 추가한다(멱등하게).
 * M0 시점에는 얹을 데이터가 없어 기본 시드와 결과가 같다.
 */
export type DemoStep = { name: string; run: (db: Db, options: SeedOptions) => Promise<void> };

export const DEMO_STEPS: DemoStep[] = [];

export async function seedDemo(db: Db, options: SeedOptions): Promise<void> {
  await seedBase(db, options);
  for (const step of DEMO_STEPS) {
    await step.run(db, options);
  }
}
