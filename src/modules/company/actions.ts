"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE_MESSAGE } from "@/lib/file-types";
import { removeFiles, runUpload, type UploadFile } from "@/lib/storage";
import { setActiveSchema } from "@/modules/master/validators";
import {
  deleteCompanyRecord,
  removeCertificateFile,
  removeCompanyLogo,
  removeItemBrochurePhoto,
  saveCertification,
  saveCompanyProfile,
  saveExhibition,
  saveExportRecord,
  saveHistory,
  saveIntellectualProperty,
  savePartner,
  setBrochureIncludeOrg,
  setCertificateFile,
  setCompanyLogo,
  setItemBrochurePhoto,
  setPartnerActive,
  type DeletableTable,
} from "./service";
import {
  brochureOptionsSchema,
  certificationSchema,
  companyProfileSchema,
  deleteSchema,
  exhibitionSchema,
  exportRecordSchema,
  historySchema,
  intellectualPropertySchema,
  noInputSchema,
  ownerIdSchema,
  partnerSchema,
} from "./validators";

export async function savePartnerAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = partnerSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => savePartner(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "거래처를 저장했습니다." };
  });
}

export async function setPartnerActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setPartnerActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}

// ───────────────────────── M1 회사정보 ─────────────────────────
// 전부 company.edit(대표, 관리 부서장, 시스템 관리자). 조회는 화면과 Route Handler 가 company.view 로 한다.

export async function saveCompanyProfileAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const input = companyProfileSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveCompanyProfile(tx, { actor: user, input, now: at }));
    // 회사명은 사무 셸(레이아웃)에도 나온다.
    revalidatePath("/", "layout");
    return { ok: true, message: "기본현황을 저장했습니다." };
  });
}

export async function saveHistoryAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const input = historySchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveHistory(tx, { actor: user, input, now: at }));
    revalidatePath("/company");
    return { ok: true, message: "연혁을 저장했습니다." };
  });
}

export async function saveCertificationAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const input = certificationSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveCertification(tx, { actor: user, input, now: at }));
    revalidatePath("/company");
    return { ok: true, message: "인증을 저장했습니다." };
  });
}

export async function saveIntellectualPropertyAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const input = intellectualPropertySchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveIntellectualProperty(tx, { actor: user, input, now: at }));
    revalidatePath("/company");
    return { ok: true, message: "특허·상표를 저장했습니다." };
  });
}

export async function saveExhibitionAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const input = exhibitionSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveExhibition(tx, { actor: user, input, now: at }));
    revalidatePath("/company");
    return { ok: true, message: "전시회를 저장했습니다." };
  });
}

export async function saveExportRecordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const input = exportRecordSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveExportRecord(tx, { actor: user, input, now: at }));
    revalidatePath("/company");
    return { ok: true, message: "수출 실적을 저장했습니다." };
  });
}

/** 이력성 자료 삭제 공통. 권한 검사 → 입력 검증 → 삭제(감사 기록) → 첨부 파일 정리. */
async function deleteRecord(formData: FormData, entity: DeletableTable): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const { id } = deleteSchema.parse(formToObject(formData));
    const fileKeys = await withTx((tx) => deleteCompanyRecord(tx, { actor: user, entity, id }));
    await removeFiles(fileKeys);
    revalidatePath("/company");
    return { ok: true, message: "삭제했습니다." };
  });
}

export async function deleteHistoryAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return deleteRecord(formData, "company_history");
}

export async function deleteCertificationAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return deleteRecord(formData, "certification");
}

export async function deleteIntellectualPropertyAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return deleteRecord(formData, "intellectual_property");
}

export async function deleteExhibitionAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return deleteRecord(formData, "exhibition");
}

export async function deleteExportRecordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return deleteRecord(formData, "export_record");
}

/** 회사소개서 구성(조직·부서별 담당자 구역 포함 여부) */
export async function saveBrochureOptionsAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const { includeOrg } = brochureOptionsSchema.parse(formToObject(formData));
    await withTx((tx) => setBrochureIncludeOrg(tx, { actor: user, includeOrg }));
    revalidatePath("/company");
    return { ok: true, message: includeOrg ? "회사소개서에 조직·담당자를 넣습니다." : "회사소개서에서 조직·담당자를 뺐습니다." };
  });
}

// ── 첨부 ──

/** 폼의 "file" 칸을 읽는다. 크기는 본문을 읽기 전에 먼저 본다. */
async function readUpload(formData: FormData): Promise<UploadFile> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new UserError("파일을 선택해 주세요.");
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new UserError(UPLOAD_TOO_LARGE_MESSAGE);
  }
  return { name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
}

export async function uploadCompanyLogoAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const file = await readUpload(formData);
    const { replacedKeys } = await runUpload((written) => withTx((tx) => setCompanyLogo(tx, { actor: user, file, written })));
    await removeFiles(replacedKeys);
    revalidatePath("/company");
    return { ok: true, message: "로고를 올렸습니다." };
  });
}

/** 입력이 없다(로고는 회사에 하나). 시그니처와 순서(권한 → 검증)는 다른 액션과 같다. */
export async function removeCompanyLogoAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    noInputSchema.parse(formToObject(formData));
    await removeFiles(await withTx((tx) => removeCompanyLogo(tx, { actor: user })));
    revalidatePath("/company");
    return { ok: true, message: "로고를 지웠습니다." };
  });
}

export async function uploadCertificateAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const { id } = ownerIdSchema.parse(formToObject(formData));
    const file = await readUpload(formData);
    const { replacedKeys } = await runUpload((written) => withTx((tx) => setCertificateFile(tx, { actor: user, file, written, certificationId: id })));
    await removeFiles(replacedKeys);
    revalidatePath("/company");
    return { ok: true, message: "인증서 사본을 올렸습니다." };
  });
}

export async function removeCertificateAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const { id } = ownerIdSchema.parse(formToObject(formData));
    await removeFiles(await withTx((tx) => removeCertificateFile(tx, { actor: user, certificationId: id })));
    revalidatePath("/company");
    return { ok: true, message: "인증서 사본을 지웠습니다." };
  });
}

export async function uploadItemPhotoAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const { id } = ownerIdSchema.parse(formToObject(formData));
    const file = await readUpload(formData);
    const { replacedKeys } = await runUpload((written) => withTx((tx) => setItemBrochurePhoto(tx, { actor: user, file, written, itemId: id })));
    await removeFiles(replacedKeys);
    revalidatePath("/company");
    return { ok: true, message: "제품 사진을 올렸습니다." };
  });
}

export async function removeItemPhotoAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("company.edit");
    const { id } = ownerIdSchema.parse(formToObject(formData));
    await removeFiles(await withTx((tx) => removeItemBrochurePhoto(tx, { actor: user, itemId: id })));
    revalidatePath("/company");
    return { ok: true, message: "제품 사진을 지웠습니다." };
  });
}
