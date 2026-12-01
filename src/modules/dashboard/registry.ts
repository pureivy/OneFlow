import { accountPanel } from "./panels/account";
import { attentionPanel } from "./panels/attention";
import { highlightsPanel } from "./panels/highlights";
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
  highlightsPanel, // M3 업무일지
  vacantPositionsPanel, // M2 조직
  accountPanel, // M0
];
