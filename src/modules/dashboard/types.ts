import type { ReactNode } from "react";
import type { SessionUser } from "@/lib/auth-core";
import type { DashboardScope } from "./queries";

/** 패널이 받는 것: 보는 사람, 기준일, 범위(대표·관리자 = 전체, 부서장 = 자기 부서, 직원 = 본인). */
export type DashboardContext = { user: SessionUser; asOf: string; scope: DashboardScope };

/**
 * 현황판 패널 한 개(파일 1개 = 패널 1개. `panels/*.tsx` 에 두고 `registry.ts` 의 목록에 추가한다).
 * - zone "top": 첫 화면(390 폭에서 스크롤 없이 보이는 곳). "주의 필요"와 숫자 몇 개만 둔다.
 * - zone "main": 그 아래. 폭이 넓으면 2열로 놓이고 wide 는 2열을 다 쓴다.
 * - visible 이 false 를 돌려주면 그 사람에게는 패널을 그리지 않는다(조회도 하지 않는다).
 * - Component 는 서버 컴포넌트다. 자기 데이터를 스스로 조회하고(금액은 view_amount 를 스스로 확인), 보여 줄 것이 없으면 빈 상태를 그린다.
 */
export type DashboardPanel = {
  key: string;
  zone: "top" | "main";
  wide?: boolean;
  visible?: (ctx: DashboardContext) => boolean;
  Component: (props: { ctx: DashboardContext }) => Promise<ReactNode> | ReactNode;
};

/** "주의 필요" 한 줄. 조건형 알림은 저장하지 않고 조회 때 계산한다. */
export type AttentionItem = { key: string; tone: "danger" | "warning"; label: string; count: number; href: string };

/** "주의 필요"의 출처 하나. 해당 없으면 빈 배열. 이후 마일스톤(납기 지연, 재고 부족 …)이 `attention.ts` 의 목록에 더한다. */
export type AttentionSource = (ctx: DashboardContext) => Promise<AttentionItem[]>;
