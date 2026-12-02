import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedDemo } from "@/db/seed/demo";
import { getFinanceSummary, getPartnerBalances, getPartnerLedger } from "@/modules/finance/queries";
import { getCashFlow, getItemProfitability, getMonthlyPnl, getPartnerProfitability, getPnlTrend, getProductionCosts, getSalesByPeriod, getSalesTrend } from "@/modules/reports/queries";
import { resetData, testDb, TEST_SEED } from "../helpers/db";

/**
 * 한 커넥션(트랜잭션)에 질의를 겹쳐 보내지 않는다.
 * pg 8 은 앞선 질의가 끝나기 전에 같은 클라이언트에 질의가 쌓이면 DeprecationWarning 을 내고(pg 9 에서 없어진다),
 * 그 경고는 프로세스에서 한 번만 찍혀 "경고가 없다"로는 확인할 수 없다. 그래서 경고가 나가는 조건
 * (client.query 가 불릴 때 대기열에 이미 질의가 있다)을 직접 센다. 세는 방법 자체는 고치기 전의 코드에서 이 테스트가
 * 실패하는 것으로 확인했다(`getOrderDemand` 의 Promise.all 세 질의 — 시연 이력이 트랜잭션을 넘겨 부른다).
 * 여기서 일부러 겹쳐 보내 보는 검사는 넣지 않았다: 그 자체가 경고를 찍는다.
 */
type QueryClient = { _queryQueue: unknown[] };
type ClientProto = { query: (this: QueryClient, ...args: unknown[]) => unknown };

describe("한 커넥션에 질의를 겹쳐 보내지 않는다", () => {
  const proto = pg.Client.prototype as unknown as ClientProto;
  const original = proto.query;
  let overlaps = 0;

  beforeEach(() => {
    overlaps = 0;
    proto.query = function (this: QueryClient, ...args: unknown[]) {
      if (this._queryQueue.length > 0) overlaps += 1;
      return original.apply(this, args);
    };
  });
  afterEach(() => {
    proto.query = original;
  });

  it("시연 시드(이력·재무 포함)와, 트랜잭션을 넘겨 부른 재무·보고 조회", async () => {
    await resetData();
    await seedDemo(testDb(), TEST_SEED);
    expect(overlaps).toBe(0);

    const D = TEST_SEED.startedOn;
    const amount = { includeAmount: true };
    const range = { from: `${D.slice(0, 7)}-01`, to: D };
    await testDb().transaction(async (tx) => {
      const balances = (await getPartnerBalances(D, amount, tx))!;
      expect(balances.rows.length).toBeGreaterThan(0);
      await getPartnerLedger(balances.rows[0].partnerId, D, amount, tx);
      await getFinanceSummary(D, amount, tx);
      await getMonthlyPnl(D, D, amount, tx);
      await getPnlTrend(D, 6, D, amount, tx);
      await getProductionCosts({ from: "2026-01-01", to: D }, amount, tx);
      await getCashFlow({ from: "2026-01-01", to: D }, amount, tx);
      await getSalesTrend(D, amount, tx);
      await getSalesByPeriod(range, amount, tx);
      await getItemProfitability(range, amount, tx);
      await getPartnerProfitability(range, amount, tx);
    });
    expect(overlaps).toBe(0);
  });
});
