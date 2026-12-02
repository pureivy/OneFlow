import { accountPanel } from "./panels/account";
import { aiSummaryPanel } from "./panels/ai-summary";
import { attendancePanel } from "./panels/attendance";
import { attentionPanel } from "./panels/attention";
import { financeTrendPanel } from "./panels/finance-trend";
import { highlightsPanel } from "./panels/highlights";
import { ordersPanel } from "./panels/orders";
import { productionPanel } from "./panels/production";
import { productionResultsPanel } from "./panels/production-results";
import { risksPanel } from "./panels/risks";
import { shippingPanel } from "./panels/shipping";
import { stockSummaryPanel } from "./panels/stock-summary";
import { taskNumbersPanel } from "./panels/task-numbers";
import { taskProgressPanel } from "./panels/task-progress";
import { vacantPositionsPanel } from "./panels/vacant-positions";
import type { DashboardPanel } from "./types";

/**
 * 현황판 패널 등록부. 화면에는 이 순서대로 나온다(zone "top" 이 먼저, 그 안에서 배열 순서).
 *
 * 패널을 더하는 법(이후 마일스톤):
 *   1. `panels/<이름>.tsx` 에 `export const <이름>Panel: DashboardPanel = { key, zone, Component }` 를 만든다(파일 1개 = 패널 1개).
 *   2. 아래 배열에 한 줄 추가한다. 첫 화면(zone "top")은 "주의 필요"와 숫자 몇 개뿐이어야 하므로 새 패널은 보통 "main" 이다.
 *   3. 새 경고는 패널을 만들지 말고 `attention.ts` 의 ATTENTION_SOURCES 에 출처를 더한다.
 * key 는 겹치면 안 된다(tests/unit/dashboard-registry.test.ts).
 */
export const DASHBOARD_PANELS: readonly DashboardPanel[] = [
  // ── 첫 화면 ──
  attentionPanel,
  taskNumbersPanel,
  // ── 아래 ──
  taskProgressPanel, // M3 업무
  ordersPanel, // M5 발주
  shippingPanel, // M9 출고 · M10 매출·미수금·미지급금
  financeTrendPanel, // M11 손익·매출·발주 금액 추이(현황판 v4)
  aiSummaryPanel, // M12 AI 요약(저장된 것만 읽는다)
  risksPanel, // M9 납기 지연·재고 부족
  productionPanel, // M6 생산계획
  productionResultsPanel, // M7 생산 계획 대비 실적
  highlightsPanel, // M3 업무일지
  stockSummaryPanel, // M8 재고
  vacantPositionsPanel, // M2 조직
  attendancePanel, // M13 오늘 근태(근태 대상이 없으면 그리지 않는다)
  accountPanel, // M0
];
