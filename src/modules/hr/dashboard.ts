import "server-only";
import { cache } from "react";
import { can } from "@/lib/authz";
import { now } from "@/lib/clock";
import type { AttentionItem, AttentionSource, DashboardContext } from "@/modules/dashboard/types";
import { attendanceScopeFor, type AttendanceScope } from "./access";
import { getAttendanceAttention, listPendingLeaves } from "./queries";

/**
 * 현황판의 근태(M13): "오늘 근태" 패널과 "주의 필요"가 같은 조회를 요청당 한 번만 쓴다(React cache).
 * - 범위: 관리 담당·대표 = 전 직원, 부서장 = 자기 부서, 그 밖 = 본인(`attendanceScopeFor`).
 *   현황판의 일반 범위(ctx.scope)와 다른 점은 관리 직원(hr.manage)이 전 직원을 본다는 것 하나다.
 * - **근태 대상(근무 형태가 있는 직원)이 범위 안에 한 명도 없으면 아무것도 띄우지 않는다.** 근태를 쓰지 않는 회사·부서의
 *   현황판에 "설정 누락"이나 빈 패널이 생기지 않게 하려는 것이다.
 * - 근태 설정이 빠졌으면 결근·퇴근 누락을 판정하지 않고(틀린 경고를 띄우지 않는다) 설정 누락만 hr.settings 권한자에게 알린다.
 * - AI 스냅샷에는 넣지 않는다.
 */
const attention = cache(async (asOf: string, scopeKey: string) => getAttendanceAttention(JSON.parse(scopeKey) as AttendanceScope, { today: asOf, now: await now() }));

export function loadAttendanceAttention(ctx: DashboardContext) {
  return attention(ctx.asOf, JSON.stringify(attendanceScopeFor(ctx.user)));
}

export const attendanceAttention: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "hr.self")) return [];
  const scope = attendanceScopeFor(ctx.user);
  const items: AttentionItem[] = [];
  const data = await loadAttendanceAttention(ctx);
  if (data.hasTargets) {
    if (data.missingSettings.length > 0) {
      if (can(ctx.user, "hr.settings")) items.push({ key: "attendance-settings", tone: "warning", label: "입력하지 않은 근태 설정", count: data.missingSettings.length, href: "/hr?tab=setup" });
    } else {
      const wide = scope.kind === "all" || scope.kind === "department";
      const href = scope.kind === "all" ? "/hr?tab=summary" : wide ? "/hr?tab=team" : "/hr";
      if (data.missingOut > 0) items.push({ key: "attendance-missing-out", tone: "danger", label: wide ? "퇴근 기록이 빠진 근태" : "퇴근 기록이 빠진 내 근태", count: data.missingOut, href });
      if (wide && data.absent > 0) items.push({ key: "attendance-absent", tone: "warning", label: "결근(기록 없는 근무일)", count: data.absent, href });
    }
  }
  const pending = await listPendingLeaves(ctx.user);
  if (pending.length > 0) items.push({ key: "leave-pending", tone: "warning", label: "승인을 기다리는 휴가", count: pending.length, href: "/hr?tab=leave" });
  return items;
};
