import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { auditLog, dailyReport, department, manual, manualVersion, notification, periodPlan, position, positionDuty, recurringTaskTemplate, task } from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { getTaskProgress, listHighlightReports } from "@/modules/dashboard/queries";
import { getOrgChart } from "@/modules/org/position-queries";
import { getTodayBoard } from "@/modules/work/task-queries";
import { ensureDailyJobs } from "@/modules/work/task-service";
import { resetAndSeed, resetData, TEST_SEED, testDb } from "../helpers/db";

/** 기본 시드 — 조직·업무(src/db/seed/work.ts). 이 파일은 M2 → M3 갈래가 고친다(시드를 늘리면 여기의 기대값도 함께). */
describe("기본 시드: 조직·업무", () => {
  beforeAll(async () => {
    await resetAndSeed();
  });

  it("업무: 직무 8개마다 업무분장 2건, 부서마다 담당 직무 매뉴얼 1건과 부서 공통 매뉴얼 1건(버전 1)이 있다. 업무(task)는 만들지 않는다", async () => {
    const db = testDb();
    const duties = await db
      .select({ code: position.code })
      .from(positionDuty)
      .innerJoin(position, sql`${position.id} = ${positionDuty.positionId}`);
    const codes = ["P10-00", "P10-01", "P20-00", "P20-01", "P30-00", "P30-01", "P40-00", "P40-01"];
    expect(duties.map((d) => d.code).sort()).toEqual(codes.flatMap((code) => [code, code]));

    const manuals = await db
      .select({ id: manual.id, positionCode: position.code, departmentCode: department.code })
      .from(manual)
      .leftJoin(position, sql`${position.id} = ${manual.positionId}`)
      .leftJoin(department, sql`${department.id} = ${manual.departmentId}`);
    expect(manuals).toHaveLength(8);
    expect(manuals.map((m) => m.positionCode).filter((c) => c !== null).sort()).toEqual(["P10-01", "P20-01", "P30-01", "P40-01"]);
    expect(manuals.map((m) => m.departmentCode).filter((c) => c !== null).sort()).toEqual(["D10", "D20", "D30", "D40"]);
    // 직무와 부서 중 정확히 하나에만 붙는다.
    for (const m of manuals) expect((m.positionCode === null) !== (m.departmentCode === null)).toBe(true);
    const versions = await db.select().from(manualVersion);
    expect(versions.map((v) => `${v.manualId}:${v.versionNo}`).sort()).toEqual(manuals.map((m) => `${m.id}:1`).sort());
    expect(await db.select().from(task)).toHaveLength(0);
  });

  it("부서마다 직무가 2개(부서장 직무 1 + 담당 직무 1)이고 모두 담당자가 있다", async () => {
    const chart = await getOrgChart({}, testDb());
    expect(chart.map((d) => d.code)).toEqual(["D10", "D20", "D30", "D40"]);
    for (const d of chart) {
      expect(d.positions.map((p) => p.isHead), d.code).toEqual([true, false]);
      expect(d.positions.every((p) => p.holder !== null), d.code).toBe(true);
      expect(d.headName, d.code).toBe(d.positions[0].holder?.name);
    }
  });

  it("정기업무 템플릿이 매일·매주 화요일·매월 1일 한 건씩 있고, 시작일은 시드 시작일이다. 화면에 들어오면 그날 몫이 생긴다", async () => {
    const db = testDb();
    const templates = await db
      .select({
        code: position.code,
        frequency: recurringTaskTemplate.frequency,
        weekday: recurringTaskTemplate.weekday,
        monthDay: recurringTaskTemplate.monthDay,
        startOn: recurringTaskTemplate.startOn,
        isActive: recurringTaskTemplate.isActive,
      })
      .from(recurringTaskTemplate)
      .innerJoin(position, sql`${position.id} = ${recurringTaskTemplate.positionId}`)
      .orderBy(position.code);
    expect(templates).toEqual([
      { code: "P20-01", frequency: "daily", weekday: null, monthDay: null, startOn: TEST_SEED.startedOn, isActive: true },
      { code: "P30-01", frequency: "weekly", weekday: 2, monthDay: null, startOn: TEST_SEED.startedOn, isActive: true },
      { code: "P40-01", frequency: "monthly", weekday: null, monthDay: 1, startOn: TEST_SEED.startedOn, isActive: true },
    ]);
    // 시작일(2026-12-01)은 화요일이자 1일이라 세 템플릿 모두 그날 몫이 생긴다. 다음 날은 매일 업무만.
    expect(await ensureDailyJobs(db, "2026-12-01", new Date("2026-12-01T09:00:00+09:00"))).toEqual({ created: 3, ran: true });
    expect(await ensureDailyJobs(db, "2026-12-02", new Date("2026-12-02T09:00:00+09:00"))).toEqual({ created: 1, ran: true });
    await resetAndSeed();
  });

  it("이름·본문은 모두 [샘플] 이다", async () => {
    const db = testDb();
    const names = [
      ...(await db.select({ name: positionDuty.title }).from(positionDuty)),
      ...(await db.select({ name: manual.title }).from(manual)),
      ...(await db.select({ name: manualVersion.content }).from(manualVersion)),
      ...(await db.select({ name: recurringTaskTemplate.title }).from(recurringTaskTemplate)),
    ].map((r) => r.name);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name.startsWith("[샘플]"), name).toBe(true);
  });
});

/** 시연 시드 — M3 업무(src/db/seed/demo-work.ts). */
describe("시연 시드: 최근 업무·업무지시·업무일지", () => {
  beforeAll(async () => {
    await resetData();
    await seedDemo(testDb(), TEST_SEED);
  });

  it("어제·오늘의 업무, 업무지시와 알림, 업무일지, 월간 메모가 [샘플] 로 들어가고 다시 실행해도 늘지 않는다", async () => {
    const db = testDb();
    const today = TEST_SEED.startedOn;
    const count = async () => ({
      tasks: (await db.select().from(task)).length,
      reports: (await db.select().from(dailyReport)).length,
      // 업무지시 알림만 센다(시연 시드의 근태 단계(M13)가 휴가 알림을 따로 넣는다)
      notifications: (await db.select().from(notification)).filter((n) => n.kind === "task_directive").length,
      plans: (await db.select().from(periodPlan)).length,
      audits: (await db.select().from(auditLog)).length,
    });
    const before = await count();
    expect(before).toMatchObject({ tasks: 5, reports: 2, notifications: 2, plans: 1 });
    await seedDemo(db, TEST_SEED);
    expect(await count()).toEqual(before);

    const tasks = await db.select().from(task);
    for (const t of tasks) expect(t.title.startsWith("[샘플]"), t.title).toBe(true);
    expect(tasks.filter((t) => t.source === "directive").map((t) => t.dueOn)).toEqual(["2026-12-03", "2026-12-03"]);
    for (const n of (await db.select().from(notification)).filter((row) => row.kind === "task_directive")) expect(n.title).toBe("업무지시: [샘플] 연말 재고 실사 준비");
    for (const r of await db.select().from(dailyReport)) {
      for (const text of [r.content, r.issuesText, r.tomorrowText]) if (text !== null) expect(text.startsWith("[샘플]"), text).toBe(true);
    }

    // 영업 직원의 오늘 업무: 어제에서 이월된 1건 + 오늘 추가한 1건. 어제 끝낸 일은 나오지 않는다.
    const [sales] = await db.select({ id: position.id }).from(position).where(sql`${position.code} = 'P10-01'`);
    const chart = await getOrgChart({}, db);
    const holder = chart.flatMap((d) => d.positions).find((p) => p.id === sales.id)!.holder!;
    const board = await getTodayBoard(holder.employeeId, today, db);
    expect(board.todo.map((t) => [t.title, t.overdue])).toEqual([
      ["[샘플] 견적서 초안 작성", true],
      ["[샘플] 주간 회의 자료 준비", false],
    ]);
    expect(board.done).toEqual([]);
    // 현황판: 영업팀 오늘 대상 2건(이월 1 + 오늘 1), 주요 업무보고 1건.
    const progress = await getTaskProgress(today, { kind: "all" }, db);
    expect(progress.totals).toEqual({ total: 2, done: 0, todo: 2, overdue: 1 });
    expect((await listHighlightReports(today, { kind: "all" }, 7, db)).map((r) => r.issuesText)).toEqual(["[샘플] 포장 설비 소음이 있어 점검을 요청했습니다."]);
  });
});
