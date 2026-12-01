import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { attachment } from "@/db/schema";
import { writeAudit, type AuditActor } from "./audit";
import type { Action } from "./authz";
import { getDb, type DbOrTx, type Tx } from "./db";
import { UserError } from "./errors";
import { FILE_TYPES, MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE_MESSAGE, type FileMime } from "./file-types";

/**
 * 파일 저장소 어댑터(로컬 디스크) + attachment 행 다루기.
 *
 * - 파일은 `<저장소 루트>/<storage_key>` 에 둔다. storage_key 는 서버가 만든다(`<폴더>/<uuid>.<확장자>`).
 *   사용자가 올린 파일 이름은 경로에 쓰지 않고 attachment.file_name 에만 남긴다.
 * - 저장소 루트: 환경변수 `STORAGE_DIR` 이 있으면 그 폴더, 없으면 `./storage/<DB 이름>`.
 *   파일은 attachment 행과 짝이므로 DB 마다 폴더를 나눈다. 그래서 개발 DB(oneflow_dev), 통합 테스트 DB,
 *   갈래별 E2E DB 가 같은 작업 폴더에서 돌아도 서로의 파일을 건드리지 않는다. `./storage` 는 커밋하지 않는다.
 * - 올릴 수 있는 형식은 PNG·JPEG·PDF 뿐이고, 파일 내용의 앞머리(매직 바이트)로 판별한다(확장자·브라우저가 보낸 형식을 믿지 않는다).
 * - 이 파일은 통합 테스트·시드가 직접 부르므로 `server-only`·`next/*` 를 import 하지 않는다.
 * - 서빙은 `/api/files/[...key]` 가 한다. 누가 볼 수 있는지는 owner_table 로 정한다(아래 ATTACHMENT_VIEW_PERMISSION).
 */

export { FILE_TYPES, IMAGE_MIMES, MAX_UPLOAD_BYTES, fileUrl, type FileMime } from "./file-types";

/**
 * owner_table 별 "이 첨부를 볼 수 있는 권한". 여기에 없는 owner_table 의 첨부는 아무에게도 서빙하지 않는다.
 * 새 모듈이 첨부를 쓰기 시작하면 한 줄을 추가한다.
 */
export const ATTACHMENT_VIEW_PERMISSION: Record<string, Action> = {
  company_profile: "company.view",
  certification: "company.view",
  item: "company.view",
};

const KEY_PATTERN = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.[a-z0-9]+$/;

function databaseName(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 설정되지 않았습니다(.env.local 확인).");
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`DB 이름을 저장소 폴더 이름으로 쓸 수 없습니다: "${name}"`);
  return name;
}

/** 저장소 루트(절대 경로). 호출할 때마다 환경변수를 읽는다(테스트가 임시 폴더로 바꾼다). */
export function storageRoot(): string {
  const override = process.env.STORAGE_DIR;
  if (override && override.trim() !== "") return path.resolve(override);
  return path.resolve(process.cwd(), "storage", databaseName());
}

export function isValidStorageKey(key: string): boolean {
  return key.length <= 200 && KEY_PATTERN.test(key);
}

/** key → 절대 경로. 형식이 다르거나 루트 밖을 가리키면 오류. */
function resolveKey(key: string): string {
  if (!isValidStorageKey(key)) throw new Error(`저장소 키 형식이 아닙니다: "${key}"`);
  const root = storageRoot();
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error(`저장소 밖의 경로입니다: "${key}"`);
  return full;
}

export function newStorageKey(folder: string, mime: FileMime): string {
  const key = `${folder}/${randomUUID()}.${FILE_TYPES[mime].ext}`;
  if (!isValidStorageKey(key)) throw new Error(`저장소 폴더 이름이 올바르지 않습니다: "${folder}"`);
  return key;
}

export async function putFile(key: string, data: Uint8Array): Promise<void> {
  const full = resolveKey(key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data);
}

/** 없으면 null */
export async function getFile(key: string): Promise<Buffer | null> {
  if (!isValidStorageKey(key)) return null;
  try {
    return await readFile(resolveKey(key));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** 파일을 지운다. 없어도 오류가 아니다. DB 변경이 커밋된 뒤에 부른다(실패해도 업무는 끝난 것이다). */
export async function removeFiles(keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    try {
      await rm(resolveKey(key), { force: true });
    } catch (error) {
      console.error("[storage] 파일을 지우지 못했습니다:", key, error);
    }
  }
}

/** 파일 앞머리로 형식을 판별한다. 허용하지 않는 형식이면 null. */
export function sniffFileType(data: Uint8Array): FileMime | null {
  const starts = (bytes: number[]) => data.length >= bytes.length && bytes.every((b, i) => data[i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  return null;
}

// ───────────────────────── attachment 행 ─────────────────────────

export type AttachmentOwner = { ownerTable: string; ownerId: number; kind: string };
export type AttachmentInfo = { id: number; storageKey: string; fileName: string; mimeType: string; sizeBytes: number };

const INFO_COLUMNS = {
  id: attachment.id,
  storageKey: attachment.storageKey,
  fileName: attachment.fileName,
  mimeType: attachment.mimeType,
  sizeBytes: attachment.sizeBytes,
};

/** 여러 행의 첨부를 한 번에 읽는다(ownerId → 가장 최근 첨부 1건). */
export async function listAttachments(
  owner: { ownerTable: string; kind: string; ownerIds: readonly number[] },
  db: DbOrTx = getDb(),
): Promise<Map<number, AttachmentInfo>> {
  const out = new Map<number, AttachmentInfo>();
  if (owner.ownerIds.length === 0) return out;
  const rows = await db
    .select({ ...INFO_COLUMNS, ownerId: attachment.ownerId })
    .from(attachment)
    .where(and(eq(attachment.ownerTable, owner.ownerTable), eq(attachment.kind, owner.kind), inArray(attachment.ownerId, [...owner.ownerIds])))
    .orderBy(asc(attachment.id));
  for (const { ownerId, ...info } of rows) out.set(ownerId, info);
  return out;
}

export async function getAttachment(owner: AttachmentOwner, db: DbOrTx = getDb()): Promise<AttachmentInfo | null> {
  return (await listAttachments({ ownerTable: owner.ownerTable, kind: owner.kind, ownerIds: [owner.ownerId] }, db)).get(owner.ownerId) ?? null;
}

/** /api/files 서빙용: 키로 첨부를 찾는다. */
export async function findAttachmentByKey(key: string, db: DbOrTx = getDb()) {
  if (!isValidStorageKey(key)) return null;
  const rows = await db
    .select({ ...INFO_COLUMNS, ownerTable: attachment.ownerTable })
    .from(attachment)
    .where(eq(attachment.storageKey, key))
    .limit(1);
  return rows[0] ?? null;
}

export type UploadFile = { name: string; data: Uint8Array };

/**
 * 파일을 올리는 트랜잭션을 감싼다. `run` 이 실패하면(업무 오류든 커밋 실패든) 그 사이 디스크에 쓴 파일을 지우고 오류를 다시 던진다.
 * 파일은 트랜잭션에 묶이지 않으므로, 이렇게 하지 않으면 롤백된 뒤 주인(attachment 행) 없는 파일이 남는다.
 *
 *   const { replacedKeys } = await runUpload((written) => withTx((tx) => setCompanyLogo(tx, { actor, file, written })));
 *   await removeFiles(replacedKeys);   // 커밋된 뒤 이전 파일 정리
 */
export async function runUpload<T>(run: (written: string[]) => Promise<T>): Promise<T> {
  const written: string[] = [];
  try {
    return await run(written);
  } catch (error) {
    await removeFiles(written);
    throw error;
  }
}

/**
 * (owner, kind) 에 첨부 1건을 둔다. 이미 있으면 바꾼다(이전 행을 지우고 새 행을 넣는다).
 * 파일을 디스크에 쓴 뒤 돌아온다. 호출한 쪽은 트랜잭션이 커밋된 뒤 `removeFiles(replacedKeys)` 로 이전 파일을 지운다.
 * 트랜잭션이 실패했을 때 방금 쓴 파일을 지우려면 `runUpload` 로 감싸고 그 `written` 을 넘긴다(쓴 키가 거기에 쌓인다).
 *
 * 같은 (owner, kind) 에 대한 교체는 트랜잭션 단위 advisory lock 으로 직렬화한다. attachment 에는 (owner, kind) 유니크가 없고
 * 주인 행이 아직 없을 수도 있어(company_profile 싱글턴) 주인 행 잠금 대신 이 잠금을 쓴다. 잠금이 없으면 두 사람이 동시에 올릴 때
 * 서로의 새 행을 보지 못해 행이 둘 남고 먼저 올린 파일이 지워지지 않는다.
 */
export async function replaceAttachment(
  tx: Tx,
  args: { actor: AuditActor; owner: AttachmentOwner; folder: string; file: UploadFile; allowed: readonly FileMime[]; written?: string[] },
): Promise<{ storageKey: string; replacedKeys: string[] }> {
  const { actor, owner, folder, file, allowed } = args;
  const allowedLabels = allowed.map((m) => FILE_TYPES[m].label).join("·");
  if (file.data.length === 0) throw new UserError("파일을 선택해 주세요.");
  if (file.data.length > MAX_UPLOAD_BYTES) {
    throw new UserError(UPLOAD_TOO_LARGE_MESSAGE);
  }
  const mime = sniffFileType(file.data);
  if (!mime || !allowed.includes(mime)) throw new UserError(`${allowedLabels} 파일만 올릴 수 있습니다.`);

  // 키 2개짜리(int4, int4) advisory lock: 다른 곳의 키 1개짜리(bigint) 잠금과 겹치지 않는다.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`attachment:${owner.ownerTable}:${owner.kind}`}), ${owner.ownerId})`);
  const removed = await tx
    .delete(attachment)
    .where(and(eq(attachment.ownerTable, owner.ownerTable), eq(attachment.ownerId, owner.ownerId), eq(attachment.kind, owner.kind)))
    .returning();
  const storageKey = newStorageKey(folder, mime);
  const fileName = path.basename(file.name.normalize("NFC").replace(/[\\/\u0000-\u001f]/g, "_")).slice(0, 200) || `file.${FILE_TYPES[mime].ext}`;
  const [created] = await tx
    .insert(attachment)
    .values({ ...owner, storageKey, fileName, mimeType: mime, sizeBytes: file.data.length, createdBy: actor?.id ?? null })
    .returning();
  await writeAudit(tx, {
    actor,
    action: removed.length > 0 ? "update" : "create",
    entityTable: "attachment",
    entityId: created.id,
    before: removed.length > 0 ? removed : undefined,
    after: created,
  });
  // 쓰기 전에 적어 둔다(쓰다 만 파일도 정리 대상이다).
  args.written?.push(storageKey);
  await putFile(storageKey, file.data);
  return { storageKey, replacedKeys: removed.map((r) => r.storageKey) };
}

/** (owner, kind) 의 첨부를 모두 지운다. kind 를 주지 않으면 그 행의 첨부 전부. 지운 파일 키를 돌려준다(커밋 뒤 removeFiles). */
export async function deleteAttachments(
  tx: Tx,
  args: { actor: AuditActor; ownerTable: string; ownerId: number; kind?: string },
): Promise<string[]> {
  const removed = await tx
    .delete(attachment)
    .where(
      and(
        eq(attachment.ownerTable, args.ownerTable),
        eq(attachment.ownerId, args.ownerId),
        args.kind === undefined ? undefined : eq(attachment.kind, args.kind),
      ),
    )
    .returning();
  for (const row of removed) {
    await writeAudit(tx, { actor: args.actor, action: "delete", entityTable: "attachment", entityId: row.id, before: row });
  }
  return removed.map((r) => r.storageKey);
}
