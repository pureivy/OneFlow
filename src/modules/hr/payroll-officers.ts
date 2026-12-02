import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { appSetting, appUser, employee, type Role } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { ForbiddenError } from "@/lib/authz";
import { getDb, type DbOrTx, type Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { notify } from "@/modules/notification/service";
import { isPayrollOwner, parseOfficerIds, PAYROLL_OFFICER_KEY, type PayrollViewer } from "./payroll-access";

/**
 * 급여 담당자 지정(M14). 대표가 지정한 계정만 급여대장을 보고 입력·확정한다(`payroll-access.ts`의 `canPayroll`).
 * - 저장: `app_setting.payroll_officer_user_ids`(계정 id 배열). 급여 테이블이 아니라 감사 기록은 `app_setting`으로 남는다(금액 없음).
 * - 지정·해제는 **대표만** 한다(시스템 관리자 불가). 당사자에게 알림을 보낸다.
 * - `afterPasswordResetByOther`: 담당자 계정의 비밀번호를 **다른 사람이** 재설정하면 지정을 자동으로 푼다
 *   (임시 비밀번호를 아는 사람이 그 계정으로 급여를 볼 수 없게). org service 의 `resetPassword`가 부른다.
 * - **명세 열람 보류**(`payroll_slip_hold_user_ids`): "내 명세"는 계정이 아니라 직원에게 붙으므로, 대표가 아닌 사람이 계정을 발급하거나
 *   비밀번호를 재설정하면(그 사람이 임시 비밀번호를 안다) 그 계정으로는 **대표가 허용할 때까지** 내 명세·명세 PDF 를 볼 수 없다.
 *   org service 의 `issueAccount`·`resetPassword`가 `holdSlipViewForForeignCredential`을 부르고, 대표가 급여 › 담당자에서 푼다.
 *   대표가 직접 발급·재설정한 계정은 보류하지 않는다(대표는 어차피 급여를 본다). 대표 계정 자신도 보류 대상이 아니다.
 * - 이 파일은 org service 를 import 하지 않는다(org → hr 방향만 있다).
 */
export const PAYROLL_LINK = "/payroll";
export const SLIP_HOLD_KEY = "payroll_slip_hold_user_ids";
export const SLIP_HOLD_MESSAGE = "이 계정은 다른 사람이 발급했거나 비밀번호를 재설정해, 대표가 확인하기 전에는 급여명세서를 볼 수 없습니다. 대표에게 열람 허용을 요청해 주세요.";

export async function getPayrollOfficerIds(db: DbOrTx = getDb()): Promise<number[]> {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, PAYROLL_OFFICER_KEY)).limit(1);
  return parseOfficerIds(row?.value);
}

/** 담당자 목록을 잠그고 읽는다(지정·해제의 직렬화) */
async function lockOfficerIds(tx: Tx): Promise<number[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('payroll_officers'))`);
  return getPayrollOfficerIds(tx);
}

async function writeOfficerIds(tx: Tx, ids: number[]): Promise<void> {
  await tx
    .insert(appSetting)
    .values({ key: PAYROLL_OFFICER_KEY, value: ids })
    .onConflictDoUpdate({ target: appSetting.key, set: { value: ids, updatedAt: sql`now()` } });
}

/** 사용 중인 대표 계정들(알림을 받는 사람) */
export async function listOwnerUserIds(db: DbOrTx, exceptUserId?: number): Promise<number[]> {
  const rows = await db
    .select({ id: appUser.id })
    .from(appUser)
    .where(and(eq(appUser.role, "ceo"), eq(appUser.isActive, true), exceptUserId === undefined ? undefined : ne(appUser.id, exceptUserId)))
    .orderBy(appUser.id);
  return rows.map((r) => r.id);
}

export type OfficerActor = PayrollViewer & { actingEmployeeId?: number | null };

/** 담당자 지정·해제(대표만). 이미 그 상태면 아무것도 하지 않는다. */
export async function setPayrollOfficer(tx: Tx, args: { actor: OfficerActor; userId: number; designate: boolean; now: Date }): Promise<{ changed: boolean; name: string }> {
  const { actor, userId, designate, now } = args;
  if (!isPayrollOwner(actor)) throw new ForbiddenError("급여 담당자는 대표만 지정·해제할 수 있습니다.");
  const before = await lockOfficerIds(tx);
  const [target] = await tx
    .select({ id: appUser.id, role: appUser.role, isActive: appUser.isActive, employeeId: appUser.employeeId, name: employee.name })
    .from(appUser)
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .where(eq(appUser.id, userId))
    .limit(1);
  if (!target) throw new UserError("계정을 찾을 수 없습니다.");
  const name = target.name ?? "";
  if (designate) {
    if (target.role === "floor" || target.employeeId === null) throw new UserError("현장 단말 계정은 급여 담당자로 지정할 수 없습니다.");
    if (target.role === "ceo") throw new UserError("대표는 지정하지 않아도 급여를 볼 수 있습니다.");
    if (!target.isActive) throw new UserError("사용 중지된 계정은 급여 담당자로 지정할 수 없습니다.");
  }
  const has = before.includes(userId);
  if (designate === has) return { changed: false, name };
  const after = designate ? [...before, userId].sort((a, b) => a - b) : before.filter((id) => id !== userId);
  await writeOfficerIds(tx, after);
  await writeAudit(tx, { actor, action: "update", entityTable: "app_setting", entityId: PAYROLL_OFFICER_KEY, before: { userIds: before }, after: { userIds: after } });
  await notify(tx, {
    recipientUserId: userId,
    kind: "payroll",
    title: designate ? "급여 담당자로 지정되었습니다" : "급여 담당자 지정이 해제되었습니다",
    body: designate ? "급여 화면에서 급여 월을 만들고 입력·확정할 수 있습니다." : "급여대장을 더 이상 볼 수 없습니다.",
    link: PAYROLL_LINK,
    now,
  });
  return { changed: true, name };
}

/**
 * 비밀번호가 다른 사람에 의해 재설정된 계정의 뒤처리(org `resetPassword`가 같은 트랜잭션에서 부른다).
 * - 급여 담당자였다면 지정을 풀고 대표 계정들에게 알린다(다시 지정하는 것은 대표의 일).
 * - 그 밖의 계정이면 "내 명세" 열람을 보류한다(`holdSlipViewForForeignCredential`).
 * - 대표 계정이었다면 **막지 않고** 대표 계정들(그 계정 포함)에게 알린다 — 대표가 잠겼을 때의 유일한 복구 길이라 막을 수 없다.
 */
export async function afterPasswordResetByOther(tx: Tx, args: { actor: { id: number; actingEmployeeId?: number | null }; target: { id: number; role: string; loginId: string }; now: Date }): Promise<{ revoked: boolean; held: boolean }> {
  const { actor, target, now } = args;
  if (actor.id === target.id) return { revoked: false, held: false };
  if (target.role === "ceo") {
    // 재설정된 계정 자신도 받는다(사용 중지된 계정이면 사용 중인 대표 목록에 없다 — 다시 로그인했을 때 보이게)
    const recipients = [...new Set([...(await listOwnerUserIds(tx)), target.id])];
    for (const recipientUserId of recipients) {
      await notify(tx, {
        recipientUserId,
        kind: "payroll",
        title: `대표 계정(${target.loginId})의 비밀번호가 다른 계정에 의해 재설정되었습니다`,
        body: "직접 요청한 것이 아니라면 비밀번호를 바꾸고 감사 기록을 확인해 주세요. 대표 계정으로 로그인하면 급여를 볼 수 있습니다.",
        link: "/settings",
        now,
      });
    }
    return { revoked: false, held: false };
  }
  // 임시 비밀번호를 아는 사람이 그 계정으로 "내 명세"를 보지 못하게 한다(대표가 한 재설정이면 보류하지 않는다)
  const { held } = await holdSlipViewForForeignCredential(tx, { actor, target, cause: "reset", now });
  const before = await lockOfficerIds(tx);
  if (!before.includes(target.id)) return { revoked: false, held };
  const after = before.filter((id) => id !== target.id);
  await writeOfficerIds(tx, after);
  await writeAudit(tx, { actor, action: "update", entityTable: "app_setting", entityId: PAYROLL_OFFICER_KEY, before: { userIds: before }, after: { userIds: after }, reason: "비밀번호 재설정에 따른 급여 담당자 자동 해제" });
  for (const recipientUserId of await listOwnerUserIds(tx)) {
    await notify(tx, {
      recipientUserId,
      kind: "payroll",
      title: `급여 담당자(${target.loginId}) 지정이 자동으로 해제되었습니다`,
      body: "그 계정의 비밀번호가 다른 계정에 의해 재설정되었습니다. 계속 맡기려면 급여 › 담당자에서 다시 지정해 주세요.",
      link: `${PAYROLL_LINK}?tab=setup`,
      now,
    });
  }
  return { revoked: true, held };
}

// ── 명세 열람 보류 ──────────────────────────────────────────────────────────
export async function getSlipHoldUserIds(db: DbOrTx = getDb()): Promise<number[]> {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, SLIP_HOLD_KEY)).limit(1);
  return parseOfficerIds(row?.value);
}

async function lockSlipHoldIds(tx: Tx): Promise<number[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('payroll_slip_holds'))`);
  return getSlipHoldUserIds(tx);
}

async function writeSlipHoldIds(tx: Tx, ids: number[]): Promise<void> {
  await tx
    .insert(appSetting)
    .values({ key: SLIP_HOLD_KEY, value: ids })
    .onConflictDoUpdate({ target: appSetting.key, set: { value: ids, updatedAt: sql`now()` } });
}

/**
 * 다른 사람이 계정의 비밀번호를 정했을 때(계정 발급·비밀번호 재설정) 그 계정의 "내 명세" 열람을 보류한다.
 * 행위자의 역할은 인자를 믿지 않고 DB 에서 읽는다 — **사용 중인 대표가 한 일이면 보류하지 않는다.**
 * 대표 계정은 보류하지 않는다(역할로 급여를 본다. 그 길은 대표 알림과 "대표 계정 변경은 대표만"으로 다룬다).
 * 보류되면 대표 계정들에게 알린다(금액 없음).
 */
export async function holdSlipViewForForeignCredential(tx: Tx, args: { actor: { id: number; actingEmployeeId?: number | null }; target: { id: number; role: string; loginId: string }; cause: "issue" | "reset"; now: Date }): Promise<{ held: boolean }> {
  const { actor, target, cause, now } = args;
  if (actor.id === target.id || target.role === "ceo" || target.role === "floor") return { held: false };
  const [actorRow] = await tx.select({ role: appUser.role, isActive: appUser.isActive }).from(appUser).where(eq(appUser.id, actor.id)).limit(1);
  if (actorRow?.role === "ceo" && actorRow.isActive) return { held: false };
  const before = await lockSlipHoldIds(tx);
  if (!before.includes(target.id)) {
    const after = [...before, target.id].sort((a, b) => a - b);
    await writeSlipHoldIds(tx, after);
    await writeAudit(tx, { actor, action: "update", entityTable: "app_setting", entityId: SLIP_HOLD_KEY, before: { userIds: before }, after: { userIds: after }, reason: cause === "issue" ? "계정 발급에 따른 급여명세 열람 보류" : "비밀번호 재설정에 따른 급여명세 열람 보류" });
  }
  for (const recipientUserId of await listOwnerUserIds(tx)) {
    await notify(tx, {
      recipientUserId,
      kind: "payroll",
      title: `계정(${target.loginId})의 급여명세 열람이 보류되었습니다`,
      body: `대표가 아닌 계정이 이 계정${cause === "issue" ? "을 발급했습니다" : "의 비밀번호를 재설정했습니다"}. 본인이 계정을 넘겨받아 비밀번호를 바꿨는지 확인한 뒤 급여 › 담당자에서 열람을 허용해 주세요.`,
      link: `${PAYROLL_LINK}?tab=setup`,
      now,
    });
  }
  return { held: true };
}

/** 명세 열람 보류 풀기(대표만). 이미 풀려 있으면 아무것도 하지 않는다. 당사자에게 알린다. */
export async function releaseSlipHold(tx: Tx, args: { actor: OfficerActor; userId: number; now: Date }): Promise<{ changed: boolean }> {
  const { actor, userId, now } = args;
  if (!isPayrollOwner(actor)) throw new ForbiddenError("급여명세 열람은 대표만 허용할 수 있습니다.");
  const before = await lockSlipHoldIds(tx);
  if (!before.includes(userId)) return { changed: false };
  const after = before.filter((id) => id !== userId);
  await writeSlipHoldIds(tx, after);
  await writeAudit(tx, { actor, action: "update", entityTable: "app_setting", entityId: SLIP_HOLD_KEY, before: { userIds: before }, after: { userIds: after } });
  await notify(tx, { recipientUserId: userId, kind: "payroll", title: "급여명세서를 다시 볼 수 있습니다", body: "대표가 이 계정의 급여명세 열람을 허용했습니다.", link: PAYROLL_LINK, now });
  return { changed: true };
}

export type SlipHoldRow = { userId: number; loginId: string; name: string | null; isActive: boolean };

/** 보류된 계정 목록(대표의 담당자 화면) */
export async function listSlipHoldAccounts(db: DbOrTx, ids: readonly number[]): Promise<SlipHoldRow[]> {
  if (ids.length === 0) return [];
  return db
    .select({ userId: appUser.id, loginId: appUser.loginId, name: employee.name, isActive: appUser.isActive })
    .from(appUser)
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .where(inArray(appUser.id, [...ids]))
    .orderBy(appUser.loginId);
}

export type OfficerCandidate = { userId: number; loginId: string; name: string; departmentName: string | null; role: Role; isOfficer: boolean };
