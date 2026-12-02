import type { Db } from "@/lib/db";
import { seedBase, type SeedOptions } from "./base";
import { seedDemoCompany } from "./demo-company";
import { seedDemoFinance } from "./demo-finance";
import { seedDemoHr } from "./demo-hr";
import { seedDemoHistory } from "./demo-history";
import { seedDemoOrders } from "./demo-orders";
import { seedDemoPayroll } from "./demo-payroll";
import { seedDemoWork } from "./demo-work";

/**
 * 시연용 시드. 기본 시드 위에 마일스톤별 시연 데이터를 얹는 자리다.
 * 각 마일스톤은 자기 모듈의 service 를 호출하는 함수를 DEMO_STEPS 에 추가한다(멱등하게).
 * 단계 함수는 이 파일에 길게 쓰지 않고 모듈 쪽 파일(예: src/db/seed/demo-company.ts)에 두고 여기서는 한 줄로 등록한다.
 * 병렬 작업 중에는 자기 갈래 표시 줄 아래에만 한 줄씩 추가한다(다른 갈래의 줄은 건드리지 않는다).
 */
export type DemoStep = { name: string; run: (db: Db, options: SeedOptions) => Promise<void>; /** 최근 30일 이력 단계(E2E 에서는 뺀다) */ history?: boolean };

export const DEMO_STEPS: DemoStep[] = [
  // ── M1 회사정보·소개서 ──
  { name: "M1 회사 로고·제품 사진", run: seedDemoCompany },
  // ── M2 → M3 조직·업무 ──
  { name: "M3 최근 업무·업무지시·업무일지", run: seedDemoWork },
  // ── M4 재고 ──
  // ── M5 발주 → M6 생산계획 → M7 패드 생산 (갈래 A) ──
  { name: "M5 발주·영업 진행", run: seedDemoOrders },
  // ── M8 재고 운영 (갈래 B) ──
  // ── M9 출고·물류 ──
  // ── M5~M9 통합: 최근 30일의 발주·생산·입고·출고·반품 이력(재고 수량이 달라지므로 E2E 에서는 뺀다) ──
  { name: "M5~M9 최근 30일 업무 이력", run: seedDemoHistory, history: true },
  // ── M10 재무: 이력이 만든 매출·매입 위에 입금·지급·진행 중인 구매발주(이력에 기대므로 같이 E2E 에서 뺀다) ──
  { name: "M10 입금·지급·구매발주", run: seedDemoFinance, history: true },
  // ── M13 근태·휴가: [샘플] 근태 설정·근무 형태·최근 출퇴근·휴가(현황판·/today·/floor 에 근태 카드가 생기므로 E2E 에서 뺀다) ──
  { name: "M13 근태·휴가", run: seedDemoHr, history: true },
  // ── M14 급여: 대표가 관리팀장을 급여 담당자로 지정, [샘플] 지난달 급여 확정(금액이 화면에 생기고 지난달 근태가 잠기므로 E2E 에서 뺀다) ──
  { name: "M14 급여", run: seedDemoPayroll, history: true },
];

/**
 * `history: false` 면 재고·발주 수량을 바꾸는 이력 단계를 뺀다. E2E 준비(`scripts/e2e-prepare.ts`)만 그렇게 부른다 —
 * E2E 는 docs/plan.md 5절의 시작 상태(제품 1 120박스 등)에서 출발한다. `pnpm db:seed:demo`와 통합 테스트는 기본값(전부)이다.
 */
export async function seedDemo(db: Db, options: SeedOptions, { history = true }: { history?: boolean } = {}): Promise<void> {
  await seedBase(db, options);
  for (const step of DEMO_STEPS) {
    if (step.history && !history) continue;
    await step.run(db, options);
  }
}
