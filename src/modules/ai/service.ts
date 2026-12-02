import { and, eq, sql } from "drizzle-orm";
import { aiReport, type AiReportKind, type AiReportSource } from "@/db/schema";
import { AI_FAKE_FAIL_SETTING, resolveAiMode, runAi, type AiResult } from "@/lib/ai";
import { writeAudit } from "@/lib/audit";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { getSetting } from "@/lib/settings";
import { CHAT_BUSY_MESSAGE, MAX_NARRATIVE_LENGTH, MAX_QUESTION_LENGTH, REPORT_IN_PROGRESS_MESSAGE } from "./labels";
import { reportPeriod } from "./period";
import { buildChatPrompt, buildReportPrompt, CHAT_SYSTEM_PROMPT, reportSystemPrompt, type ChatTurn } from "./prompts";
import { buildReportSnapshot, type ReportSnapshot } from "./snapshot";
import { templateNarrative } from "./template";

/**
 * AI 보고(M12)의 쓰기·호출. **모델을 부르는 곳은 이 파일뿐이다**(`tests/unit/ai-report.test.ts`의 "모델을 부르는 곳"이 소스를 훑어 고정).
 * 부르는 쪽은 Server Action(보고 생성)과 Route Handler(질의응답)뿐이고, 화면 렌더·`ensureDailyJobs`는 부르지 않는다.
 * Next API 를 쓰지 않는다(통합 테스트가 직접 부른다). 권한(`canUseAi`)은 부르는 쪽이 먼저 확인한다.
 *
 * 보고 생성의 순서 — 모델 호출(수 초~수십 초) 동안 DB 트랜잭션·잠금을 쥐지 않는다:
 *   ① 진행 중 표시(프로세스 안, 같은 (종류, 기간)이면 거부) ② 스냅샷 읽기(트랜잭션 없음) ③ 모델 호출
 *   ④ 짧은 트랜잭션: advisory lock → 그 (종류, 기간) 행을 넣거나 갱신 → 감사 기록.
 * 다른 프로세스와 겹쳐도 ④의 잠금과 유니크 키로 행은 하나다(나중에 끝난 쪽의 내용이 남는다).
 * AI 줄이 차서 받지 못한 호출(`code: "busy"`)은 실패 보고로 저장하지 않고 `UserError`로 돌려보낸다
 * (잠깐 붐빈 것 때문에 저장된 AI 보고를 기본 양식으로 덮어쓰지 않는다).
 */
type Actor = { id: number };

// 진행 중 표시는 globalThis 에 둔다(Next 빌드에서 Route Handler 와 Server Action 이 이 모듈의 사본을 따로 가질 수 있다).
type InFlight = { reports: Set<string>; chats: Set<number> };
const globalForAi = globalThis as unknown as { __oneflowAiInFlight?: InFlight };
function inFlight(): InFlight {
  return (globalForAi.__oneflowAiInFlight ??= { reports: new Set(), chats: new Set() });
}

/** fake 모드에서만 `app_setting.ai_fake_fail`을 읽는다(E2E 가 켜고 끈다). cli 모드에서는 읽지 않는다. */
async function fakeFailReason(db: DbOrTx): Promise<string | null> {
  if (resolveAiMode() !== "fake") return null;
  const value = await getSetting<unknown>(AI_FAKE_FAIL_SETTING, db);
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function clipNarrative(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_NARRATIVE_LENGTH ? `${trimmed.slice(0, MAX_NARRATIVE_LENGTH)}…` : trimmed;
}

export type SaveReportInput = {
  actor: Actor;
  kind: AiReportKind;
  periodStart: string;
  snapshot: ReportSnapshot;
  narrative: string;
  source: AiReportSource;
  /** template 이면 필수 */
  failureReason: string | null;
  /** ai 면 필수 */
  model: string | null;
  now: Date;
};

/**
 * (종류, 기간)당 1행으로 저장한다. 있으면 모든 칸을 갱신하고(template → ai 로 바뀌면 실패 사유를 지운다) 감사 기록에 전·후를 남긴다.
 * 같은 (종류, 기간)의 동시 저장은 advisory lock 으로 직렬화한다.
 */
export async function saveReport(tx: Tx, input: SaveReportInput): Promise<{ id: number; created: boolean }> {
  const { actor, kind, periodStart, snapshot, source, now } = input;
  const narrative = clipNarrative(input.narrative);
  if (narrative === "") throw new UserError("보고서 내용이 비어 있습니다.");
  const failureReason = source === "template" ? input.failureReason?.trim() || "사유 없음" : null;
  const model = source === "ai" ? (input.model ?? "unknown") : input.model;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ai_report:${kind}:${periodStart}`}))`);
  const [before] = await tx.select().from(aiReport).where(and(eq(aiReport.kind, kind), eq(aiReport.periodStart, periodStart))).for("update").limit(1);
  const values = { snapshot, narrative, source, failureReason, model, generatedBy: actor.id, generatedAt: now };
  if (!before) {
    const [created] = await tx.insert(aiReport).values({ kind, periodStart, ...values }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "ai_report", entityId: created.id, after: created });
    return { id: created.id, created: true };
  }
  const [after] = await tx.update(aiReport).set(values).where(eq(aiReport.id, before.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "ai_report", entityId: after.id, before, after });
  return { id: after.id, created: false };
}

export type GenerateReportResult = { id: number; created: boolean; kind: AiReportKind; periodStart: string; source: AiReportSource; failureReason: string | null };

/**
 * 보고서를 만든다(다시 만들면 같은 행을 갱신). `date`는 기간 안의 아무 날짜다(주 보고는 그 주, 월 보고는 그 달).
 * 모델 호출이 실패하면 스냅샷 숫자로 만든 템플릿 보고를 `source = 'template'`과 실패 사유와 함께 저장한다.
 */
export async function generateReport(args: { actor: Actor; kind: AiReportKind; date: string; today: string; now: Date }, db: Db = getDb()): Promise<GenerateReportResult> {
  const { actor, kind, today, now } = args;
  const period = reportPeriod(kind, args.date);
  if (!period) throw new UserError("날짜를 선택해 주세요.");
  if (kind === "dashboard" && period.periodStart !== today) throw new UserError("현황판 요약은 오늘 기준으로만 만듭니다.");
  if (period.periodStart > today) throw new UserError("아직 시작하지 않은 기간의 보고서는 만들 수 없습니다.");

  const key = `${kind}:${period.periodStart}`;
  const flights = inFlight().reports;
  if (flights.has(key)) throw new UserError(REPORT_IN_PROGRESS_MESSAGE);
  flights.add(key);
  try {
    const snapshot = await buildReportSnapshot(period, today, db);
    const fakeFail = await fakeFailReason(db);
    const result: AiResult = await runAi({ system: reportSystemPrompt(kind), prompt: buildReportPrompt(snapshot), fakeFail });
    if (!result.ok && result.code === "busy") throw new UserError(result.reason);
    const saved = await db.transaction((tx) =>
      saveReport(tx, {
        actor,
        kind,
        periodStart: period.periodStart,
        snapshot,
        narrative: result.ok ? result.text : templateNarrative(snapshot),
        source: result.ok ? "ai" : "template",
        failureReason: result.ok ? null : result.reason,
        model: result.model,
        now,
      }),
    );
    return { ...saved, kind, periodStart: period.periodStart, source: result.ok ? "ai" : "template", failureReason: result.ok ? null : result.reason };
  } finally {
    flights.delete(key);
  }
}

export type ChatAnswer = { ok: true; answer: string; snapshot: ReportSnapshot } | { ok: false; reason: string; snapshot: ReportSnapshot | null };

/**
 * 경영 질의응답: 오늘 기준 스냅샷(현황판 요약과 같은 모양)을 넣은 **단일 호출**. 대화는 저장하지 않는다
 * (이전 문답은 부르는 쪽이 보내 준 것 몇 개만 프롬프트에 넣는다). 던지지 않는다 — 실패는 사유와 함께 돌려준다.
 * 한 사람이 동시에 보낼 수 있는 질문은 1개다.
 */
export async function answerQuestion(args: { userId: number; question: string; history?: readonly ChatTurn[]; today: string }, db: DbOrTx = getDb()): Promise<ChatAnswer> {
  const question = args.question.trim().slice(0, MAX_QUESTION_LENGTH);
  if (question === "") return { ok: false, reason: "질문을 입력해 주세요.", snapshot: null };
  const chats = inFlight().chats;
  if (chats.has(args.userId)) return { ok: false, reason: CHAT_BUSY_MESSAGE, snapshot: null };
  chats.add(args.userId);
  try {
    const snapshot = await buildReportSnapshot(reportPeriod("dashboard", args.today)!, args.today, db);
    const fakeFail = await fakeFailReason(db);
    const result = await runAi({ system: CHAT_SYSTEM_PROMPT, prompt: buildChatPrompt(snapshot, question, args.history ?? []), fakeFail });
    if (!result.ok) return { ok: false, reason: result.reason, snapshot };
    return { ok: true, answer: clipNarrative(result.text), snapshot };
  } catch (error) {
    console.error("[ai chat]", error);
    return { ok: false, reason: "스냅샷을 만드는 중 오류가 났습니다.", snapshot: null };
  } finally {
    chats.delete(args.userId);
  }
}
