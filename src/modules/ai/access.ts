import { can, type AuthUser } from "@/lib/authz";

/**
 * AI 보고·질의응답·현황판 AI 요약을 쓸 수 있는가(M12). 스냅샷에 금액이 들어가므로 `report.view` + `view_amount` 둘 다 본다
 * (대표·시스템 관리자, 관리·영업). 현장 단말은 둘 다 없다. 같은 규칙의 권한 이름을 하나 더 만들지 않았다.
 */
export function canUseAi(user: AuthUser | null | undefined): boolean {
  return can(user, "report.view") && can(user, "view_amount");
}
