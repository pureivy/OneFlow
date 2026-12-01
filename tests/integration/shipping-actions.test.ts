import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { item, lot, padRequest, partner, salesReturn, salesReturnLine, shipment, shipmentLine, shipmentPick } from "@/db/schema";
import { createSession } from "@/lib/auth-core";
import { setTestClock } from "@/lib/clock";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import { confirmShipment, createShipment, pickShipment } from "@/modules/shipping/service";
import { createFieldWorker, createTestUser, resetAndSeed, testDb } from "../helpers/db";
import { setRequestToken } from "../helpers/next-context";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

/**
 * 출고 사무 액션의 재전송 방지(리뷰 반영): 출고계획 등록과 반품 접수는 폼의 요청 번호로 한 번만 처리된다.
 * 같은 번호가 다시 오면(두 번 누름·네트워크 재전송) 문서를 다시 만들지 않고 처음 결과를 돌려준다.
 * 기본 시드(기준일 2026-12-01): 제품 2 = LOT 10 + 10.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");

describe("출고 사무 액션의 재전송 방지", () => {
  let items: Record<string, number>;
  let partners: Record<string, number>;
  let logisticsUserId: number;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    const db = testDb();
    items = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((r) => [r.code, r.id]));
    partners = Object.fromEntries((await db.select({ id: partner.id, code: partner.code }).from(partner)).map((r) => [r.code, r.id]));
    const logistics = await createTestUser({ role: "manager", departmentFunction: "logistics" });
    logisticsUserId = logistics.userId;
    const { token } = await createSession(db, { userId: logistics.userId, role: "manager", now: new Date() });
    setRequestToken(token);
  });

  const form = (values: Record<string, string | number>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(values)) data.set(key, String(value));
    return data;
  };

  it("샘플 출고계획: 같은 요청 번호로 두 번 보내도 출고 1건·할당 1벌이고, 새 번호로는 한 건 더 생긴다", async () => {
    const { createShipmentAction } = await import("@/modules/shipping/actions");
    const requestId = newPadRequestId();
    const shipForm = (id: string | null) =>
      form({ ...(id === null ? {} : { requestId: id }), kind: "sample", partnerId: partners["C001"], plannedOn: TODAY, lines: JSON.stringify([{ itemId: items["FG-002"], qty: "8" }]) });

    const first = await createShipmentAction(null, shipForm(requestId));
    expect(first).toMatchObject({ ok: true, message: expect.stringContaining("출고계획 SH-2612-0001") });
    if (!first.ok || !first.data) throw new Error("출고계획이 만들어져야 합니다");
    expect(first.data.nextRequestId).not.toBe(requestId);

    // 재전송: 같은 출고를 돌려주고 새로 만들지 않는다. 재고도 한 번만 잡힌다.
    const again = await createShipmentAction(null, shipForm(requestId));
    expect(again).toMatchObject({ ok: true, message: expect.stringContaining("출고계획 SH-2612-0001"), data: { id: first.data.id } });
    expect(await testDb().select().from(shipment)).toHaveLength(1);
    const allocated = await testDb().select({ qty: shipmentPick.allocatedQty }).from(shipmentPick);
    expect(allocated.map((a) => a.qty)).toEqual(["8.000"]);
    const [claimed] = await testDb().select().from(padRequest).where(eq(padRequest.requestId, requestId));
    expect(claimed).toMatchObject({ kind: "office.shipment.create", userId: logisticsUserId });

    // 화면이 받은 다음 번호로 보내면 새 출고다.
    expect(await createShipmentAction(null, shipForm(first.data.nextRequestId))).toMatchObject({ ok: true, message: expect.stringContaining("SH-2612-0002") });
    expect(await testDb().select().from(shipment)).toHaveLength(2);

    // 요청 번호가 없으면 입력 검증에서 막힌다(아무것도 만들지 않는다).
    expect(await createShipmentAction(null, shipForm(null))).toMatchObject({ ok: false });
    expect(await testDb().select().from(shipment)).toHaveLength(2);
  });

  it("실패한 요청은 번호를 쓰지 않는다: 같은 번호로 고쳐서 다시 보내면 처리된다", async () => {
    const { createShipmentAction } = await import("@/modules/shipping/actions");
    const requestId = newPadRequestId();
    const shipForm = (plannedOn: string) => form({ requestId, kind: "sample", partnerId: partners["C001"], plannedOn, lines: JSON.stringify([{ itemId: items["FG-002"], qty: "3" }]) });
    expect(await createShipmentAction(null, shipForm("2026-11-30"))).toMatchObject({ ok: false, error: "출고 예정일은 오늘 이후여야 합니다." });
    expect(await testDb().select().from(padRequest).where(eq(padRequest.requestId, requestId))).toHaveLength(0);
    expect(await createShipmentAction(null, shipForm(TODAY))).toMatchObject({ ok: true });
    expect(await testDb().select().from(shipment)).toHaveLength(1);
  });

  it("반품 접수: 같은 요청 번호로 두 번 보내도 반품 1건이고 반품 수량이 두 배가 되지 않는다", async () => {
    const { createReturnAction } = await import("@/modules/shipping/actions");
    // 확정된 샘플 출고(제품 2 × 6)를 service 로 만든다.
    const db = testDb();
    const padUser = await createTestUser({ role: "floor" });
    const pad = { id: padUser.userId, actingEmployeeId: (await createFieldWorker()).employeeId };
    const created = await db.transaction((tx) =>
      createShipment(tx, { actor: { id: logisticsUserId }, input: { kind: "sample", partnerId: partners["C001"], plannedOn: TODAY, lines: [{ itemId: items["FG-002"], qty: "6" }] }, today: TODAY, now: NOW }),
    );
    const [allocated] = await db
      .select({ id: shipmentPick.id, lotId: shipmentPick.lotId })
      .from(shipmentPick)
      .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
      .where(eq(shipmentLine.shipmentId, created.id))
      .orderBy(asc(shipmentPick.id));
    await db.transaction((tx) => pickShipment(tx, { actor: pad, employeeId: pad.actingEmployeeId, input: { shipmentId: created.id, lotId: allocated.lotId, qty: "6" }, today: TODAY, now: NOW }));
    await db.transaction((tx) => confirmShipment(tx, { actor: pad, employeeId: pad.actingEmployeeId, shipmentId: created.id, partial: false, today: TODAY, now: NOW }));
    expect((await db.select().from(lot).where(eq(lot.id, allocated.lotId)))[0].itemId).toBe(items["FG-002"]);

    const requestId = newPadRequestId();
    const returnForm = (id: string) => form({ requestId: id, shipmentId: created.id, kind: "exchange", reason: "[테스트] 파손", lines: JSON.stringify([{ shipmentPickId: allocated.id, qty: "3" }]) });
    const first = await createReturnAction(null, returnForm(requestId));
    expect(first).toMatchObject({ ok: true, message: "RT-2612-0001 을 접수했습니다." });
    if (!first.ok || !first.data) throw new Error("반품이 접수돼야 합니다");

    // 재전송: 한도(6) 안이라 방지가 없으면 두 번째 접수가 통과해 반품 수량이 6 이 된다.
    expect(await createReturnAction(null, returnForm(requestId))).toMatchObject({ ok: true, message: "RT-2612-0001 을 접수했습니다." });
    expect(await db.select().from(salesReturn)).toHaveLength(1);
    expect((await db.select({ qty: salesReturnLine.qty }).from(salesReturnLine)).map((l) => l.qty)).toEqual(["3.000"]);
    expect((await db.select().from(padRequest).where(eq(padRequest.requestId, requestId)))[0].kind).toBe("office.return.create");

    // 다음 번호로 보낸 것은 사람이 한 두 번째 접수다.
    expect(await createReturnAction(null, returnForm(first.data.nextRequestId))).toMatchObject({ ok: true, message: "RT-2612-0002 을 접수했습니다." });
    expect(await db.select().from(salesReturn)).toHaveLength(2);
  });
});
