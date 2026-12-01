import { eq } from "drizzle-orm";
import { partner } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import type { PartnerInput } from "./validators";

/** 거래처 마스터의 쓰기 로직. 삭제는 없고 사용 중지로 남긴다. */
type Actor = { id: number; actingEmployeeId?: number | null };

export async function savePartner(tx: Tx, args: { actor: Actor; input: PartnerInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  if (!input.isCustomer && !input.isSupplier) throw new UserError("매출처와 매입처 중 하나 이상을 선택해 주세요.");
  const dup = await tx.select({ id: partner.id }).from(partner).where(eq(partner.code, input.code)).limit(1);
  if (dup[0] && dup[0].id !== input.id) throw new UserError(`거래처 코드 ${input.code}는 이미 쓰고 있습니다.`);

  const values = {
    code: input.code,
    name: input.name,
    region: input.region,
    isCustomer: input.isCustomer,
    isSupplier: input.isSupplier,
    currency: input.currency,
    country: input.country,
    bizRegNo: input.bizRegNo,
    ceoName: input.ceoName,
    address: input.address,
    contactName: input.contactName,
    phone: input.phone,
    email: input.email,
    showInBrochure: input.showInBrochure,
    note: input.note,
  };
  if (input.id === undefined) {
    const [created] = await tx.insert(partner).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "partner", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(partner).where(eq(partner.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("거래처를 찾을 수 없습니다.");
  const [after] = await tx.update(partner).set({ ...values, updatedAt: now }).where(eq(partner.id, input.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "partner", entityId: after.id, before, after });
  return after.id;
}

export async function setPartnerActive(tx: Tx, args: { actor: Actor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const { actor, id, isActive, now } = args;
  const [before] = await tx.select().from(partner).where(eq(partner.id, id)).for("update").limit(1);
  if (!before) throw new UserError("거래처를 찾을 수 없습니다.");
  if (before.isActive === isActive) return;
  const [after] = await tx.update(partner).set({ isActive, updatedAt: now }).where(eq(partner.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "partner", entityId: id, before, after });
}
