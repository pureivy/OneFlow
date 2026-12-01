import "server-only";
import { cache } from "react";
import { getTaskProgress, listVacantPositions, type DashboardScope } from "./queries";
import type { DashboardContext } from "./types";

/** 여러 패널이 같은 조회를 쓰므로 한 요청 안에서는 한 번만 읽는다(React cache. 인자는 원시값이어야 같은 호출로 본다). */
const taskProgress = cache((asOf: string, scopeKey: string) => getTaskProgress(asOf, JSON.parse(scopeKey) as DashboardScope));
const vacantPositions = cache((asOf: string, scopeKey: string) => listVacantPositions(asOf, JSON.parse(scopeKey) as DashboardScope));

export function loadTaskProgress(ctx: DashboardContext) {
  return taskProgress(ctx.asOf, JSON.stringify(ctx.scope));
}

export function loadVacantPositions(ctx: DashboardContext) {
  return vacantPositions(ctx.asOf, JSON.stringify(ctx.scope));
}
