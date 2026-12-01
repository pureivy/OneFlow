import "server-only";
import { cache } from "react";
import { now, seoulDate } from "@/lib/clock";
import { getDb } from "@/lib/db";
import { ensureDailyJobs } from "./task-service";

/**
 * 오늘분 정기업무가 만들어져 있게 한다(Next 쪽 래퍼). 사무 레이아웃과 /today·/tasks·/dashboard 가 렌더 첫머리에 부른다.
 * - 레이아웃은 화면 사이를 옮겨 다닐 때 다시 렌더되지 않으므로(확인된 프레임워크 규약), 밤새 열어 둔 탭이
 *   다음 날 업무 화면으로 옮겨 가도 생성이 빠지지 않게 업무 화면도 직접 부른다. 한 요청 안에서는 React cache 로 1회다.
 * - 이미 오늘 돌았으면 app_setting 조회 1번으로 끝난다.
 * - 실패해도 화면은 그대로 뜬다(서버 로그에만 남긴다). 다음 요청이 다시 시도한다.
 */
export const runDailyJobs = cache(async (): Promise<void> => {
  try {
    const at = await now();
    await ensureDailyJobs(getDb(), seoulDate(at), at);
  } catch (error) {
    console.error("[daily-jobs]", error);
  }
});
