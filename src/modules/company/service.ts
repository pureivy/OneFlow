import { eq } from "drizzle-orm";
import { certification, companyHistory, companyProfile, exhibition, exportRecord, intellectualProperty, item, partner } from "@/db/schema";
import { writeAudit, type AuditActor } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { IMAGE_MIMES } from "@/lib/file-types";
import { COMPANY_NAME_KEY, getCompanyName, setSetting } from "@/lib/settings";
import { deleteAttachments, replaceAttachment, type UploadFile } from "@/lib/storage";
import { BROCHURE_INCLUDE_ORG_KEY, getBrochureIncludeOrg } from "./brochure";
import { BROCHURE_PHOTO_KIND, CERTIFICATE_KIND, LOGO_OWNER } from "./queries";
import type {
  CertificationInput,
  CompanyProfileInput,
  ExhibitionInput,
  ExportRecordInput,
  HistoryInput,
  IntellectualPropertyInput,
  PartnerInput,
} from "./validators";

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

// ───────────────────────── M1 회사정보 ─────────────────────────
// 연혁·인증·특허·전시회·수출 실적은 이력성 자료라 삭제를 허용한다(감사 로그에 지운 내용이 남는다).

/** 기본현황 저장. 회사명은 app_setting.company_name 하나가 원본이다. company_profile 행이 없으면 만든다. */
export async function saveCompanyProfile(tx: Tx, args: { actor: Actor; input: CompanyProfileInput; now: Date }): Promise<void> {
  const { actor, input, now } = args;
  const { companyName, ...values } = input;

  const beforeName = await getCompanyName(tx);
  if (beforeName !== companyName) {
    await setSetting(tx, COMPANY_NAME_KEY, companyName);
    await writeAudit(tx, {
      actor,
      action: "update",
      entityTable: "app_setting",
      entityId: COMPANY_NAME_KEY,
      before: { value: beforeName },
      after: { value: companyName },
    });
  }

  const [before] = await tx.select().from(companyProfile).where(eq(companyProfile.id, 1)).for("update").limit(1);
  if (!before) {
    const [created] = await tx.insert(companyProfile).values({ id: 1, ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "company_profile", entityId: 1, after: created });
    return;
  }
  const [after] = await tx.update(companyProfile).set({ ...values, updatedAt: now }).where(eq(companyProfile.id, 1)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "company_profile", entityId: 1, before, after });
}

type SaveArgs<T> = { actor: Actor; input: T; now: Date };

export async function saveHistory(tx: Tx, { actor, input, now }: SaveArgs<HistoryInput>): Promise<number> {
  const { id, ...values } = input;
  if (id === undefined) {
    const [created] = await tx.insert(companyHistory).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "company_history", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(companyHistory).where(eq(companyHistory.id, id)).for("update").limit(1);
  if (!before) throw new UserError("연혁 항목을 찾을 수 없습니다.");
  const [after] = await tx.update(companyHistory).set({ ...values, updatedAt: now }).where(eq(companyHistory.id, id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "company_history", entityId: id, before, after });
  return id;
}

export async function saveCertification(tx: Tx, { actor, input, now }: SaveArgs<CertificationInput>): Promise<number> {
  const { id, ...values } = input;
  if (values.issuedOn && values.expiresOn && values.expiresOn < values.issuedOn) {
    throw new UserError("유효기간 만료일은 취득일보다 빠를 수 없습니다.");
  }
  if (id === undefined) {
    const [created] = await tx.insert(certification).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "certification", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(certification).where(eq(certification.id, id)).for("update").limit(1);
  if (!before) throw new UserError("인증을 찾을 수 없습니다.");
  const [after] = await tx.update(certification).set({ ...values, updatedAt: now }).where(eq(certification.id, id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "certification", entityId: id, before, after });
  return id;
}

export async function saveIntellectualProperty(tx: Tx, { actor, input, now }: SaveArgs<IntellectualPropertyInput>): Promise<number> {
  const { id, ...values } = input;
  if (id === undefined) {
    const [created] = await tx.insert(intellectualProperty).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "intellectual_property", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(intellectualProperty).where(eq(intellectualProperty.id, id)).for("update").limit(1);
  if (!before) throw new UserError("특허·상표 항목을 찾을 수 없습니다.");
  const [after] = await tx.update(intellectualProperty).set({ ...values, updatedAt: now }).where(eq(intellectualProperty.id, id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "intellectual_property", entityId: id, before, after });
  return id;
}

export async function saveExhibition(tx: Tx, { actor, input, now }: SaveArgs<ExhibitionInput>): Promise<number> {
  const { id, ...values } = input;
  if (values.startOn && values.endOn && values.endOn < values.startOn) throw new UserError("종료일은 시작일보다 빠를 수 없습니다.");
  if (id === undefined) {
    const [created] = await tx.insert(exhibition).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "exhibition", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(exhibition).where(eq(exhibition.id, id)).for("update").limit(1);
  if (!before) throw new UserError("전시회를 찾을 수 없습니다.");
  const [after] = await tx.update(exhibition).set({ ...values, updatedAt: now }).where(eq(exhibition.id, id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "exhibition", entityId: id, before, after });
  return id;
}

export async function saveExportRecord(tx: Tx, { actor, input, now }: SaveArgs<ExportRecordInput>): Promise<number> {
  const { id, ...values } = input;
  if (values.partnerId !== null) {
    const found = await tx.select({ id: partner.id }).from(partner).where(eq(partner.id, values.partnerId)).limit(1);
    if (found.length === 0) throw new UserError("거래처를 찾을 수 없습니다.");
  }
  if (values.itemId !== null) {
    const found = await tx.select({ id: item.id }).from(item).where(eq(item.id, values.itemId)).limit(1);
    if (found.length === 0) throw new UserError("품목을 찾을 수 없습니다.");
  }
  if (id === undefined) {
    const [created] = await tx.insert(exportRecord).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "export_record", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(exportRecord).where(eq(exportRecord.id, id)).for("update").limit(1);
  if (!before) throw new UserError("수출 실적을 찾을 수 없습니다.");
  const [after] = await tx.update(exportRecord).set({ ...values, updatedAt: now }).where(eq(exportRecord.id, id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "export_record", entityId: id, before, after });
  return id;
}

/** 삭제할 수 있는 이력성 자료 */
const DELETABLE = {
  company_history: { table: companyHistory, label: "연혁 항목" },
  certification: { table: certification, label: "인증" },
  intellectual_property: { table: intellectualProperty, label: "특허·상표 항목" },
  exhibition: { table: exhibition, label: "전시회" },
  export_record: { table: exportRecord, label: "수출 실적" },
} as const;
export type DeletableTable = keyof typeof DELETABLE;

/**
 * 이력성 자료 한 행을 지운다. 지운 내용은 감사 로그의 before 에 남는다. 그 행의 첨부(인증서 사본)도 함께 지운다.
 * 돌려주는 값은 지워야 할 파일 키다(트랜잭션이 커밋된 뒤 removeFiles).
 */
export async function deleteCompanyRecord(tx: Tx, args: { actor: Actor; entity: DeletableTable; id: number }): Promise<string[]> {
  const { actor, entity, id } = args;
  const { table, label } = DELETABLE[entity];
  const removed = await tx.delete(table).where(eq(table.id, id)).returning();
  if (removed.length === 0) throw new UserError(`${label}을(를) 찾을 수 없습니다. 이미 지워졌을 수 있습니다.`);
  await writeAudit(tx, { actor, action: "delete", entityTable: entity, entityId: id, before: removed[0] });
  return deleteAttachments(tx, { actor, ownerTable: entity, ownerId: id });
}

// ───────────────────────── 첨부(로고·인증서 사본·제품 사진) ─────────────────────────

/** 시연 시드는 행위자 없이(null) 올린다. written 은 runUpload 가 주는 "이번에 디스크에 쓴 키" 목록이다(실패 시 정리용). */
type UploadArgs = { actor: AuditActor; file: UploadFile; written?: string[] };
type Uploaded = { storageKey: string; replacedKeys: string[] };

/** 회사 로고(1장). PNG·JPG. */
export async function setCompanyLogo(tx: Tx, { actor, file, written }: UploadArgs): Promise<Uploaded> {
  return replaceAttachment(tx, { actor, owner: LOGO_OWNER, folder: "company", file, allowed: IMAGE_MIMES, written });
}

export async function removeCompanyLogo(tx: Tx, { actor }: { actor: Actor }): Promise<string[]> {
  return deleteAttachments(tx, { actor, ...LOGO_OWNER });
}

/** 인증서 사본(인증당 1개). PDF·PNG·JPG. */
export async function setCertificateFile(tx: Tx, { actor, file, written, certificationId }: UploadArgs & { certificationId: number }): Promise<Uploaded> {
  const found = await tx.select({ id: certification.id }).from(certification).where(eq(certification.id, certificationId)).for("update").limit(1);
  if (found.length === 0) throw new UserError("인증을 찾을 수 없습니다.");
  return replaceAttachment(tx, {
    actor,
    owner: { ownerTable: "certification", ownerId: certificationId, kind: CERTIFICATE_KIND },
    folder: "certification",
    file,
    allowed: ["application/pdf", ...IMAGE_MIMES],
    written,
  });
}

export async function removeCertificateFile(tx: Tx, { actor, certificationId }: { actor: Actor; certificationId: number }): Promise<string[]> {
  return deleteAttachments(tx, { actor, ownerTable: "certification", ownerId: certificationId, kind: CERTIFICATE_KIND });
}

/**
 * 제품의 소개서 사진(품목당 1장). PNG·JPG.
 * 품목 행은 고치지 않는다(품목 마스터는 inventory 모듈의 것). attachment 에만 쓴다.
 */
export async function setItemBrochurePhoto(tx: Tx, { actor, file, written, itemId }: UploadArgs & { itemId: number }): Promise<Uploaded> {
  const found = await tx.select({ id: item.id }).from(item).where(eq(item.id, itemId)).limit(1);
  if (found.length === 0) throw new UserError("품목을 찾을 수 없습니다.");
  return replaceAttachment(tx, {
    actor,
    owner: { ownerTable: "item", ownerId: itemId, kind: BROCHURE_PHOTO_KIND },
    folder: "item",
    file,
    allowed: IMAGE_MIMES,
    written,
  });
}

export async function removeItemBrochurePhoto(tx: Tx, { actor, itemId }: { actor: Actor; itemId: number }): Promise<string[]> {
  return deleteAttachments(tx, { actor, ownerTable: "item", ownerId: itemId, kind: BROCHURE_PHOTO_KIND });
}

/** 회사소개서 구성 저장: 조직(부서별 담당자) 구역을 넣을지(app_setting.brochure_include_org). 바뀐 때만 감사 기록을 남긴다. */
export async function setBrochureIncludeOrg(tx: Tx, args: { actor: Actor; includeOrg: boolean }): Promise<void> {
  const before = await getBrochureIncludeOrg(tx);
  if (before === args.includeOrg) return;
  await setSetting(tx, BROCHURE_INCLUDE_ORG_KEY, args.includeOrg);
  await writeAudit(tx, {
    actor: args.actor,
    action: "update",
    entityTable: "app_setting",
    entityId: BROCHURE_INCLUDE_ORG_KEY,
    before: { value: before },
    after: { value: args.includeOrg },
  });
}
