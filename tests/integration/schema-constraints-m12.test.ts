import { sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AI_REPORT_KINDS, AI_REPORT_SOURCES } from "@/db/schema";
import { resetData, testDb } from "../helpers/db";

/**
 * M12 스키마(system.ts: ai_report)의 DB 제약. 마이그레이션 0010.
 * 2026-12-01 은 화요일, 2026-11-30 은 월요일이다.
 */
async function run(query: SQL): Promise<void> {
  await testDb().execute(query);
}

async function rejects(query: SQL, pattern: RegExp): Promise<void> {
  let caught: unknown = null;
  try {
    await testDb().execute(query);
  } catch (error) {
    caught = error;
  }
  expect(caught, "DB 가 거부해야 한다").not.toBeNull();
  const messages = [caught, (caught as { cause?: unknown }).cause].map((e) => (e instanceof Error ? e.message : String(e ?? ""))).join("\n");
  expect(messages).toMatch(pattern);
}

const base = sql`insert into ai_report (kind, period_start, snapshot, narrative, source, failure_reason, model, generated_by, generated_at)`;

beforeEach(async () => {
  await resetData();
  await run(sql`insert into app_user (login_id, password_hash, role) values ('U1', 'h', 'ceo')`);
});

describe("enum 값 목록", () => {
  it("스키마 파일의 as const 배열이 CHECK 와 같은 값을 내보낸다", () => {
    expect([...AI_REPORT_KINDS]).toEqual(["daily", "weekly", "monthly", "dashboard"]);
    expect([...AI_REPORT_SOURCES]).toEqual(["ai", "template"]);
  });
});

describe("ai_report", () => {
  it("종류 네 가지와 출처 두 가지가 들어가고, (종류, 기간 시작일)당 1행이다", async () => {
    await run(sql`${base} values
      ('daily', '2026-12-01', '{"a":1}', '서술', 'ai', null, 'sonnet', 1, now()),
      ('weekly', '2026-11-30', '{}', '서술', 'ai', null, 'sonnet', 1, now()),
      ('monthly', '2026-12-01', '{}', '기본 양식', 'template', '응답 시간 초과', 'sonnet', 1, now()),
      ('dashboard', '2026-12-01', '{}', '기본 양식', 'template', 'AI 기능이 꺼져 있습니다', null, 1, now())`);
    const rows = await testDb().execute(sql`select kind, source, failure_reason is not null as failed from ai_report order by id`);
    expect(rows.rows).toEqual([
      { kind: "daily", source: "ai", failed: false },
      { kind: "weekly", source: "ai", failed: false },
      { kind: "monthly", source: "template", failed: true },
      { kind: "dashboard", source: "template", failed: true },
    ]);

    // 같은 날짜라도 종류가 다르면 따로다(위의 daily·monthly·dashboard 2026-12-01). 같은 종류·기간은 유니크.
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '다시', 'ai', null, 'sonnet', 1, now())`, /ai_report_kind_period_uq/);
    // 다시 생성 = 그 행을 갱신(upsert).
    await run(sql`${base} values ('daily', '2026-12-01', '{"a":2}', '다시 만든 서술', 'template', '한도 초과', 'sonnet', 1, now())
      on conflict (kind, period_start) do update set snapshot = excluded.snapshot, narrative = excluded.narrative, source = excluded.source,
        failure_reason = excluded.failure_reason, model = excluded.model, generated_by = excluded.generated_by, generated_at = excluded.generated_at`);
    const again = await testDb().execute(sql`select narrative, source, snapshot from ai_report where kind = 'daily'`);
    expect(again.rows).toEqual([{ narrative: "다시 만든 서술", source: "template", snapshot: { a: 2 } }]);
  });

  it("종류·출처는 정해진 값만", async () => {
    await rejects(sql`${base} values ('yearly', '2026-12-01', '{}', '서술', 'ai', null, 'sonnet', 1, now())`, /ai_report_kind_check/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'human', null, 'sonnet', 1, now())`, /ai_report_(source|failure)_check/);
  });

  it("주간은 월요일, 월간은 1일에서만 시작한다(일간·현황판은 아무 날짜)", async () => {
    await rejects(sql`${base} values ('weekly', '2026-12-01', '{}', '서술', 'ai', null, 'sonnet', 1, now())`, /ai_report_period_start_check/);
    await rejects(sql`${base} values ('monthly', '2026-12-02', '{}', '서술', 'ai', null, 'sonnet', 1, now())`, /ai_report_period_start_check/);
    await run(sql`${base} values ('daily', '2026-12-02', '{}', '서술', 'ai', null, 'sonnet', 1, now()), ('dashboard', '2026-12-06', '{}', '서술', 'ai', null, 'sonnet', 1, now())`);
  });

  it("스냅샷은 JSON 객체, 서술은 비어 있을 수 없다", async () => {
    await rejects(sql`${base} values ('daily', '2026-12-01', '[]', '서술', 'ai', null, 'sonnet', 1, now())`, /ai_report_snapshot_check/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '"x"', '서술', 'ai', null, 'sonnet', 1, now())`, /ai_report_snapshot_check/);
    await rejects(sql`${base} values ('daily', '2026-12-01', null, '서술', 'ai', null, 'sonnet', 1, now())`, /null value in column "snapshot"/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '  ', 'ai', null, 'sonnet', 1, now())`, /ai_report_narrative_check/);
  });

  it("출처와 실패 사유는 함께 움직인다: ai 는 사유 없음 + 모델 필수, template 은 사유 필수", async () => {
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'ai', '사유', 'sonnet', 1, now())`, /ai_report_failure_check/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'ai', null, null, 1, now())`, /ai_report_failure_check/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'template', null, 'sonnet', 1, now())`, /ai_report_failure_check/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'template', ' ', 'sonnet', 1, now())`, /ai_report_failure_check/);
  });

  it("생성자·생성 시각은 필수이고 생성자는 계정을 가리킨다", async () => {
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'ai', null, 'sonnet', null, now())`, /null value in column "generated_by"/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'ai', null, 'sonnet', 1, null)`, /null value in column "generated_at"/);
    await rejects(sql`${base} values ('daily', '2026-12-01', '{}', '서술', 'ai', null, 'sonnet', 99, now())`, /ai_report_generated_by_app_user_id_fk/);
  });
});
