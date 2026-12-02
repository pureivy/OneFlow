import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachment,
  auditLog,
  certification,
  companyHistory,
  companyProfile,
  department,
  employee,
  exportRecord,
  item,
  partner,
  position,
  positionAssignment,
  type Role,
} from "@/db/schema";
import { makeSamplePng } from "@/db/seed/demo-company";
import { createSession } from "@/lib/auth-core";
import { ForbiddenError } from "@/lib/authz";
import { setTestClock } from "@/lib/clock";
import { MAX_UPLOAD_BYTES } from "@/lib/file-types";
import { getCompanyName } from "@/lib/settings";
import { getFile, storageRoot } from "@/lib/storage";
import { getBrochureData, getBrochureIncludeOrg } from "@/modules/company/brochure";
import { CERT_EXPIRING_DAYS, certExpiry, listCertifications, listCertificationsNeedingAttention, listExportRecords } from "@/modules/company/queries";
import { createTestUser, resetData, testDb } from "../helpers/db";
import { waitForLockWaiters } from "../helpers/locks";
import { RedirectSignal, setRequestToken } from "../helpers/next-context";
import { pdfText, squash } from "./pdf-text";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

/**
 * M1 회사정보·회사소개서: Server Action → DB → getBrochureData → PDF(Route Handler)까지 실제로 이어 본다.
 * 파일은 임시 폴더(STORAGE_DIR)에 쓴다.
 */
const TODAY = "2026-12-01";
const FORBIDDEN = { ok: false, error: new ForbiddenError().message };
const storageDir = mkdtempSync(path.join(os.tmpdir(), "oneflow-company-test-"));

type TestUserOptions = { role: Role; departmentFunction: "sales" | "production" | "logistics" | "admin" | null; isAdmin?: boolean };
const ADMIN_MANAGER: TestUserOptions = { role: "manager", departmentFunction: "admin" };
const ADMIN_STAFF: TestUserOptions = { role: "staff", departmentFunction: "admin" };
const SALES_STAFF: TestUserOptions = { role: "staff", departmentFunction: "sales" };
const PRODUCTION_STAFF: TestUserOptions = { role: "staff", departmentFunction: "production" };
const FLOOR: TestUserOptions = { role: "floor", departmentFunction: null };

async function signInAs(options: TestUserOptions): Promise<number> {
  const user = await createTestUser(options);
  const { token } = await createSession(testDb(), { userId: user.userId, role: options.role, now: new Date() });
  setRequestToken(token);
  return user.userId;
}

function form(values: Record<string, string | File>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function pngFile(name = "[샘플] 그림.png", size: [number, number] = [60, 40]): File {
  return new File([new Uint8Array(makeSamplePng(size[0], size[1], [[29, 78, 216], [219, 234, 254]]))], name, { type: "image/png" });
}

async function actions() {
  return import("@/modules/company/actions");
}

async function profilePdf(query = ""): Promise<Response> {
  const { GET } = await import("@/app/api/company/profile.pdf/route");
  return GET(new Request(`http://localhost/api/company/profile.pdf${query}`));
}

async function profilePdfText(): Promise<string> {
  const response = await profilePdf();
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/pdf");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(Buffer.from(bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
  return pdfText(bytes);
}

async function fetchFile(storageKey: string): Promise<Response> {
  const { GET } = await import("@/app/api/files/[...key]/route");
  return GET(new Request(`http://localhost/api/files/${storageKey}`), { params: Promise.resolve({ key: storageKey.split("/") }) });
}

async function audits(entityTable: string): Promise<{ action: string; userId: number | null; before: unknown; after: unknown }[]> {
  return testDb()
    .select({ action: auditLog.action, userId: auditLog.userId, before: auditLog.before, after: auditLog.after })
    .from(auditLog)
    .where(eq(auditLog.entityTable, entityTable))
    .orderBy(auditLog.id);
}

beforeEach(async () => {
  process.env.STORAGE_DIR = storageDir;
  await resetData();
  setRequestToken(null);
  setTestClock(`${TODAY}T09:00:00+09:00`);
});

afterAll(() => {
  delete process.env.STORAGE_DIR;
  rmSync(storageDir, { recursive: true, force: true });
});

describe("연혁 → 회사소개서 PDF", () => {
  it("연혁 1행을 추가하면 PDF 텍스트에 그 행이 들어가고, 고치면 다음 렌더에 반영되고, 지우면 빠진다", async () => {
    const { saveHistoryAction, deleteHistoryAction } = await actions();
    const adminId = await signInAs(ADMIN_MANAGER);

    const before = await profilePdfText();
    expect(before).not.toContain(squash("연혁"));

    expect(
      await saveHistoryAction(null, form({ period: "1999-03", title: "[샘플] 통합 테스트 연혁 제목", description: "[샘플] 연혁 설명 글", showInBrochure: "on", sortOrder: "1" })),
    ).toEqual({ ok: true, message: "연혁을 저장했습니다." });
    const [row] = await testDb().select().from(companyHistory);
    expect(row).toMatchObject({ eventDate: "1999-03-01", datePrecision: "month", title: "[샘플] 통합 테스트 연혁 제목", showInBrochure: true, sortOrder: 1 });

    const added = await profilePdfText();
    expect(added).toContain(squash("연혁"));
    expect(added).toContain(squash("1999. 03"));
    expect(added).toContain(squash("[샘플] 통합 테스트 연혁 제목"));
    expect(added).toContain(squash("[샘플] 연혁 설명 글"));

    // 값 수정 → 저장본이 없으므로 다음 렌더에 바로 반영된다.
    expect(
      await saveHistoryAction(null, form({ id: String(row.id), period: "1999", title: "[샘플] 고친 연혁 제목", description: "", showInBrochure: "on", sortOrder: "1" })),
    ).toMatchObject({ ok: true });
    const edited = await profilePdfText();
    expect(edited).toContain(squash("[샘플] 고친 연혁 제목"));
    expect(edited).not.toContain(squash("[샘플] 통합 테스트 연혁 제목"));
    expect(edited).not.toContain(squash("[샘플] 연혁 설명 글"));
    expect(edited).not.toContain(squash("1999. 03"));

    // 소개서 노출을 끄면 PDF 에서만 빠진다(행은 남는다).
    expect(await saveHistoryAction(null, form({ id: String(row.id), period: "1999", title: "[샘플] 고친 연혁 제목", sortOrder: "1" }))).toMatchObject({ ok: true });
    expect(await profilePdfText()).not.toContain(squash("[샘플] 고친 연혁 제목"));
    expect(await testDb().select().from(companyHistory)).toHaveLength(1);

    // 삭제는 허용하고 지운 내용을 감사 로그에 남긴다.
    expect(await deleteHistoryAction(null, form({ id: String(row.id) }))).toEqual({ ok: true, message: "삭제했습니다." });
    expect(await testDb().select().from(companyHistory)).toHaveLength(0);
    const log = await audits("company_history");
    expect(log.map((a) => a.action)).toEqual(["create", "update", "update", "delete"]);
    expect(log.every((a) => a.userId === adminId)).toBe(true);
    expect(log[3].before).toMatchObject({ title: "[샘플] 고친 연혁 제목", showInBrochure: false });
    expect(await deleteHistoryAction(null, form({ id: String(row.id) }))).toMatchObject({ ok: false, error: expect.stringContaining("찾을 수 없습니다") });
  });

  it("시기는 연·연-월·연-월-일로 받고, 틀린 형식은 그 칸의 오류로 돌려준다", async () => {
    const { saveHistoryAction } = await actions();
    await signInAs(ADMIN_MANAGER);
    const save = (period: string) => saveHistoryAction(null, form({ period, title: `[샘플] ${period || "날짜 없음"}`, showInBrochure: "on" }));

    for (const period of ["1999", "1999-03", "1999-03-15", ""]) expect(await save(period), period).toMatchObject({ ok: true });
    const rows = await testDb().select().from(companyHistory).orderBy(companyHistory.id);
    expect(rows.map((r) => [r.eventDate, r.datePrecision])).toEqual([
      ["1999-01-01", "year"],
      ["1999-03-01", "month"],
      ["1999-03-15", "day"],
      [null, "month"],
    ]);

    for (const period of ["99", "1999-13", "1999-02-30", "작년"]) {
      const result = await save(period);
      expect(result, period).toMatchObject({ ok: false, fieldErrors: { period: [expect.stringContaining("연도(2020)")] } });
    }
    expect(await saveHistoryAction(null, form({ period: "1999" }))).toMatchObject({ ok: false, fieldErrors: { title: ["내용을 입력해 주세요."] } });
    expect(await testDb().select().from(companyHistory)).toHaveLength(4);
  });
});

describe("권한", () => {
  it("staff 는 회사정보를 고치지 못한다(관리 부서 직원 포함). 조회와 소개서 PDF 는 된다", async () => {
    const { saveHistoryAction, deleteHistoryAction, saveCompanyProfileAction, saveCertificationAction, uploadCompanyLogoAction } = await actions();
    await signInAs(ADMIN_MANAGER);
    expect(await saveHistoryAction(null, form({ title: "[샘플] 관리 부서장이 넣은 연혁", showInBrochure: "on" }))).toMatchObject({ ok: true });
    const [row] = await testDb().select().from(companyHistory);

    for (const staff of [ADMIN_STAFF, SALES_STAFF, PRODUCTION_STAFF]) {
      await signInAs(staff);
      const label = `${staff.role}:${staff.departmentFunction}`;
      expect(await saveHistoryAction(null, form({ title: "[샘플] 직원이 넣으려는 연혁", showInBrochure: "on" })), label).toEqual(FORBIDDEN);
      expect(await saveHistoryAction(null, form({ id: String(row.id), title: "[샘플] 직원이 고치려는 제목", showInBrochure: "on" })), label).toEqual(FORBIDDEN);
      expect(await deleteHistoryAction(null, form({ id: String(row.id) })), label).toEqual(FORBIDDEN);
      expect(await saveCompanyProfileAction(null, form({ companyName: "[샘플] 직원이 바꾼 회사명" })), label).toEqual(FORBIDDEN);
      expect(await saveCertificationAction(null, form({ name: "[샘플] 직원이 넣으려는 인증" })), label).toEqual(FORBIDDEN);
      expect(await uploadCompanyLogoAction(null, form({ file: pngFile() })), label).toEqual(FORBIDDEN);
      // 읽기는 된다.
      expect(await profilePdfText(), label).toContain(squash("[샘플] 관리 부서장이 넣은 연혁"));
    }
    expect(await testDb().select().from(companyHistory)).toEqual([row]);
    expect(await testDb().select().from(certification)).toHaveLength(0);
    expect(await testDb().select().from(attachment)).toHaveLength(0);
    expect(await getCompanyName(testDb())).toBe("(주)알앤알코리아");
    expect((await audits("company_history")).map((a) => a.action)).toEqual(["create"]);
  });

  it("영업·생산·물류 부서장도 고치지 못하고, 대표와 관리 부서장은 고친다", async () => {
    const { saveHistoryAction } = await actions();
    const attempt = () => saveHistoryAction(null, form({ title: "[샘플] 연혁", showInBrochure: "on" }));
    for (const fn of ["sales", "production", "logistics"] as const) {
      await signInAs({ role: "manager", departmentFunction: fn });
      expect(await attempt(), fn).toEqual(FORBIDDEN);
    }
    await signInAs({ role: "ceo", departmentFunction: null });
    expect(await attempt()).toMatchObject({ ok: true });
    await signInAs(ADMIN_MANAGER);
    expect(await attempt()).toMatchObject({ ok: true });
    expect(await testDb().select().from(companyHistory)).toHaveLength(2);
  });

  it("소개서 PDF: 비로그인 401, 현장 단말 403, 비밀번호 변경 대상 403", async () => {
    expect((await profilePdf()).status).toBe(401);
    await signInAs(FLOOR);
    expect((await profilePdf()).status).toBe(403);
    const pending = await createTestUser({ role: "staff", departmentFunction: "sales", mustChangePassword: true });
    setRequestToken((await createSession(testDb(), { userId: pending.userId, role: "staff", now: new Date() })).token);
    expect((await profilePdf()).status).toBe(403);
  });

  it("비로그인 액션은 /login 으로 보낸다", async () => {
    const { saveHistoryAction, uploadCompanyLogoAction } = await actions();
    await expect(saveHistoryAction(null, form({ title: "[샘플]" }))).rejects.toBeInstanceOf(RedirectSignal);
    await expect(uploadCompanyLogoAction(null, form({ file: pngFile() }))).rejects.toBeInstanceOf(RedirectSignal);
  });
});

describe("기본현황", () => {
  it("회사명은 app_setting 에, 나머지는 company_profile 싱글턴에 저장하고 PDF 에 반영된다. 빈 항목은 PDF 에서 빠진다", async () => {
    const { saveCompanyProfileAction } = await actions();
    await signInAs(ADMIN_MANAGER);
    expect(await testDb().select().from(companyProfile)).toHaveLength(0);

    expect(await saveCompanyProfileAction(null, form({ companyName: "" }))).toMatchObject({ ok: false, fieldErrors: { companyName: ["회사명을 입력해 주세요."] } });
    expect(await saveCompanyProfileAction(null, form({ companyName: "[샘플] 새 회사명", email: "메일아님" }))).toMatchObject({
      ok: false,
      fieldErrors: { email: ["이메일 형식이 맞지 않습니다."] },
    });
    expect(await getCompanyName(testDb())).toBe("(주)알앤알코리아");

    expect(
      await saveCompanyProfileAction(
        null,
        form({
          companyName: "[샘플] 새 회사명",
          nameEn: "[Sample] New Name",
          ceoName: "[샘플] 대표자",
          foundedOn: "1999-04-05",
          address: "[샘플] 주소",
          businessType: "[샘플] 업종",
          businessSummary: "[샘플] 첫 문단입니다.\n[샘플] 둘째 문단입니다.",
          vision: "",
        }),
      ),
    ).toEqual({ ok: true, message: "기본현황을 저장했습니다." });

    expect(await getCompanyName(testDb())).toBe("[샘플] 새 회사명");
    const rows = await testDb().select().from(companyProfile);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 1, nameEn: "[Sample] New Name", ceoName: "[샘플] 대표자", foundedOn: "1999-04-05", vision: null, phone: null });
    expect((await audits("app_setting")).map((a) => [a.action, a.before, a.after])).toEqual([
      ["update", { value: "(주)알앤알코리아" }, { value: "[샘플] 새 회사명" }],
    ]);
    expect((await audits("company_profile")).map((a) => a.action)).toEqual(["create"]);

    const text = await profilePdfText();
    for (const expected of ["[샘플] 새 회사명", "[Sample] New Name", "회사 개요", "대표자", "[샘플] 대표자", "설립일", "1999. 04. 05", "사업 소개", "[샘플] 첫 문단입니다.", "[샘플] 둘째 문단입니다."]) {
      expect(text, expected).toContain(squash(expected));
    }
    for (const absent of ["비전", "전화", "팩스", "사업자등록번호", "연혁", "인증 현황", "제품 소개", "주요 거래처"]) {
      expect(text, absent).not.toContain(squash(absent));
    }

    // 회사명을 그대로 두고 다시 저장하면 app_setting 감사 기록이 늘지 않는다.
    expect(await saveCompanyProfileAction(null, form({ companyName: "[샘플] 새 회사명", vision: "[샘플] 비전" }))).toMatchObject({ ok: true });
    expect(await audits("app_setting")).toHaveLength(1);
    expect((await audits("company_profile")).map((a) => a.action)).toEqual(["create", "update"]);
    expect((await testDb().select().from(companyProfile))[0]).toMatchObject({ vision: "[샘플] 비전", nameEn: null });
  });
});

describe("인증: 유효기간", () => {
  it("certExpiry 는 기준일(asOf)로 유효·임박·만료를 가른다", () => {
    expect(certExpiry(null, TODAY)).toEqual({ status: "none", daysLeft: null });
    expect(certExpiry("2026-11-30", TODAY)).toEqual({ status: "expired", daysLeft: -1 });
    expect(certExpiry(TODAY, TODAY)).toEqual({ status: "expiring", daysLeft: 0 });
    expect(CERT_EXPIRING_DAYS).toBe(60);
    expect(certExpiry("2027-01-30", TODAY)).toEqual({ status: "expiring", daysLeft: 60 });
    expect(certExpiry("2027-01-31", TODAY)).toEqual({ status: "valid", daysLeft: 61 });
    // 같은 만료일도 기준일이 바뀌면 상태가 바뀐다.
    expect(certExpiry("2027-01-31", "2026-12-02").status).toBe("expiring");
    expect(certExpiry("2027-01-31", "2027-02-01").status).toBe("expired");
  });

  it("목록은 asOf 기준 상태를 달고, 만료된 인증은 그날부터 소개서에서 빠진다", async () => {
    const { saveCertificationAction } = await actions();
    await signInAs(ADMIN_MANAGER);
    const save = (values: Record<string, string>) => saveCertificationAction(null, form({ showInBrochure: "on", ...values }));
    expect(await save({ name: "[샘플] 유효 인증", issuedOn: "2025-01-01", expiresOn: "2028-01-01", sortOrder: "1" })).toMatchObject({ ok: true });
    expect(await save({ name: "[샘플] 임박 인증", expiresOn: "2026-12-31", sortOrder: "2" })).toMatchObject({ ok: true });
    expect(await save({ name: "[샘플] 만료 인증", expiresOn: "2026-11-30", sortOrder: "3" })).toMatchObject({ ok: true });
    expect(await save({ name: "[샘플] 기한 없는 인증", sortOrder: "4" })).toMatchObject({ ok: true });
    expect(await save({ name: "[샘플] 거꾸로 된 기간", issuedOn: "2026-06-01", expiresOn: "2026-05-31" })).toMatchObject({
      ok: false,
      fieldErrors: { expiresOn: ["유효기간 만료일은 취득일보다 빠를 수 없습니다."] },
    });

    const statuses = async (asOf: string) => (await listCertifications(asOf, testDb())).map((r) => [r.name, r.expiry.status, r.expiry.daysLeft]);
    expect(await statuses(TODAY)).toEqual([
      ["[샘플] 유효 인증", "valid", 396],
      ["[샘플] 임박 인증", "expiring", 30],
      ["[샘플] 만료 인증", "expired", -1],
      ["[샘플] 기한 없는 인증", "none", null],
    ]);
    expect((await listCertificationsNeedingAttention(TODAY, testDb())).map((r) => r.name)).toEqual(["[샘플] 만료 인증", "[샘플] 임박 인증"]);
    expect((await statuses("2027-01-01")).map((r) => r[1])).toEqual(["valid", "expired", "expired", "none"]);

    const brochureNames = async (asOf: string) => (await getBrochureData({ asOf, canViewAmount: false }, testDb())).certifications.map((c) => c.name);
    expect(await brochureNames(TODAY)).toEqual(["[샘플] 유효 인증", "[샘플] 임박 인증", "[샘플] 기한 없는 인증"]);
    expect(await brochureNames("2027-01-01")).toEqual(["[샘플] 유효 인증", "[샘플] 기한 없는 인증"]);

    // Route Handler 는 서버 시계의 오늘을 쓴다.
    const todayText = await profilePdfText();
    expect(todayText).toContain(squash("[샘플] 임박 인증"));
    expect(todayText).toContain(squash("2025. 01. 01 ~ 2028. 01. 01"));
    expect(todayText).not.toContain(squash("[샘플] 만료 인증"));
    setTestClock("2027-01-01T09:00:00+09:00");
    expect(await profilePdfText()).not.toContain(squash("[샘플] 임박 인증"));
  });
});

describe("수출 실적: 금액 권한", () => {
  it("금액은 view_amount 권한자에게만 조회되고, 소개서 PDF 에도 그 사람 것에만 나온다", async () => {
    const { saveExportRecordAction } = await actions();
    await signInAs(ADMIN_MANAGER);
    const [buyer] = await testDb().insert(partner).values({ code: "TC1", name: "[샘플] 해외 바이어", region: "overseas", isCustomer: true }).returning();

    expect(await saveExportRecordAction(null, form({ year: "", currency: "USD" }))).toMatchObject({ ok: false, fieldErrors: { year: ["연도를 입력해 주세요."] } });
    expect(await saveExportRecordAction(null, form({ year: "1999", currency: "USD", amount: "-1" }))).toMatchObject({
      ok: false,
      fieldErrors: { amount: ["0 이상의 숫자로 입력해 주세요."] },
    });
    expect(await saveExportRecordAction(null, form({ year: "1999", currency: "usd", amount: "12,345.6", partnerId: "999999" }))).toEqual({
      ok: false,
      error: "거래처를 찾을 수 없습니다.",
    });
    expect(
      await saveExportRecordAction(
        null,
        form({ year: "1999", month: "", country: "[샘플] 수출국", partnerId: String(buyer.id), productDesc: "[샘플] 수출 품목군", amount: "12,345.6", currency: "usd", amountKrw: "15000000", showInBrochure: "on" }),
      ),
    ).toEqual({ ok: true, message: "수출 실적을 저장했습니다." });
    const [saved] = await testDb().select().from(exportRecord);
    expect(saved).toMatchObject({ year: 1999, month: null, amount: "12345.60", currency: "USD", amountKrw: "15000000.00", partnerId: buyer.id });

    const [allowed] = await listExportRecords({ canViewAmount: true }, testDb());
    expect(allowed).toMatchObject({ amount: "12345.60", amountKrw: "15000000.00", partnerName: "[샘플] 해외 바이어" });
    const [hidden] = await listExportRecords({ canViewAmount: false }, testDb());
    expect(hidden).toMatchObject({ amount: null, amountKrw: null, country: "[샘플] 수출국" });

    const withAmount = await getBrochureData({ asOf: TODAY, canViewAmount: true }, testDb());
    expect(withAmount.exports).toEqual([{ period: "1999년", country: "[샘플] 수출국", product: "[샘플] 수출 품목군", partner: "[샘플] 해외 바이어", amount: "USD 12,345.60 (KRW 15,000,000)" }]);
    expect(withAmount.showExportAmount).toBe(true);
    const withoutAmount = await getBrochureData({ asOf: TODAY, canViewAmount: false }, testDb());
    expect(withoutAmount.exports[0].amount).toBeNull();
    expect(withoutAmount.showExportAmount).toBe(false);
    expect(JSON.stringify(withoutAmount)).not.toContain("12345");
    expect(JSON.stringify(withoutAmount)).not.toContain("12,345");

    // 관리 부서장(금액 권한 있음)의 PDF 에는 금액이 있고, 영업 직원에게도 있고, 생산 직원의 PDF 에는 없다.
    expect(await profilePdfText()).toContain(squash("USD 12,345.60"));
    await signInAs(SALES_STAFF);
    expect(await profilePdfText()).toContain(squash("USD 12,345.60"));
    await signInAs(PRODUCTION_STAFF);
    const productionText = await profilePdfText();
    expect(productionText).toContain(squash("[샘플] 수출 품목군"));
    expect(productionText).not.toContain("12,345");
    expect(productionText).not.toContain("금액");
  });
});

describe("회사소개서 데이터 조립", () => {
  it("노출을 켠 사용 중 품목·거래처만 담고, 구분별로 묶는다", async () => {
    const db = testDb();
    await db.insert(item).values([
      { code: "T-1", name: "[샘플] 노출 제품", itemType: "finished", unit: "박스", showInBrochure: true, brochureText: "[샘플] 소개 문구", spec: "1kg" },
      { code: "T-2", name: "[샘플] 숨긴 제품", itemType: "finished", unit: "박스", showInBrochure: false },
      { code: "T-3", name: "[샘플] 사용 중지 제품", itemType: "finished", unit: "박스", showInBrochure: true, isActive: false },
    ]);
    await db.insert(partner).values([
      { code: "P-1", name: "[샘플] 국내 거래처", region: "domestic", isCustomer: true, showInBrochure: true },
      { code: "P-2", name: "[샘플] 해외 거래처", region: "overseas", isCustomer: true, showInBrochure: true },
      { code: "P-3", name: "[샘플] 숨긴 거래처", region: "domestic", isCustomer: true, showInBrochure: false },
      { code: "P-4", name: "[샘플] 사용 중지 거래처", region: "domestic", isCustomer: true, showInBrochure: true, isActive: false },
    ]);
    const data = await getBrochureData({ asOf: TODAY, canViewAmount: false }, db);
    expect(data.companyName).toBe("(주)알앤알코리아");
    expect(data.asOf).toBe(TODAY);
    expect(data.overview).toEqual([{ label: "회사명", value: "(주)알앤알코리아" }]);
    expect(data.productGroups.flatMap((g) => g.products)).toEqual([{ name: "[샘플] 노출 제품", spec: "1kg", text: "[샘플] 소개 문구", photo: null }]);
    expect(data.partners).toEqual([
      { region: "국내", names: ["[샘플] 국내 거래처"] },
      { region: "해외", names: ["[샘플] 해외 거래처"] },
    ]);
    expect(data.history).toEqual([]);
    expect(data.logo).toBeNull();

    await signInAs(SALES_STAFF);
    const text = await profilePdfText();
    for (const expected of ["제품 소개", "[샘플] 노출 제품", "[샘플] 소개 문구", "주요 거래처", "[샘플] 국내 거래처", "[샘플] 해외 거래처"]) {
      expect(text, expected).toContain(squash(expected));
    }
    for (const absent of ["[샘플] 숨긴 제품", "[샘플] 사용 중지 제품", "[샘플] 숨긴 거래처", "[샘플] 사용 중지 거래처"]) {
      expect(text, absent).not.toContain(squash(absent));
    }
  });
});

describe("파일 업로드와 /api/files 접근 권한", () => {
  it("로고를 올리면 저장소에 파일이 생기고, 사무 계정은 받고, 비로그인 401·현장 단말 403·없는 키 404", async () => {
    const { uploadCompanyLogoAction, removeCompanyLogoAction } = await actions();
    const adminId = await signInAs(ADMIN_MANAGER);
    const file = pngFile("[샘플] 회사 로고.png");
    const bytes = Buffer.from(await file.arrayBuffer());

    expect(await uploadCompanyLogoAction(null, form({ file }))).toEqual({ ok: true, message: "로고를 올렸습니다." });
    const [row] = await testDb().select().from(attachment);
    expect(row).toMatchObject({ ownerTable: "company_profile", ownerId: 1, kind: "logo", fileName: "[샘플] 회사 로고.png", mimeType: "image/png", sizeBytes: bytes.length, createdBy: adminId });
    // 키는 서버가 만든다(올린 파일 이름이 경로에 들어가지 않는다).
    expect(row.storageKey).toMatch(/^company\/[0-9a-f-]{36}\.png$/);
    expect(storageRoot()).toBe(storageDir);
    expect(existsSync(path.join(storageDir, row.storageKey))).toBe(true);

    const ok = await fetchFile(row.storageKey);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("image/png");
    expect(decodeURIComponent((ok.headers.get("Content-Disposition") ?? "").split("filename*=UTF-8''")[1])).toBe("[샘플] 회사 로고.png");
    expect(Buffer.from(await ok.arrayBuffer()).equals(bytes)).toBe(true);
    // 그림은 화면에 그대로 보여 준다(inline). 그래도 문서로 열렸을 때 아무것도 실행·요청하지 못하게 CSP 를 단다.
    expect(ok.headers.get("Content-Disposition")).toMatch(/^inline; /);
    expect(ok.headers.get("Content-Security-Policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");

    // company.view 는 사무 전원: 생산 직원도 받는다.
    await signInAs(PRODUCTION_STAFF);
    expect((await fetchFile(row.storageKey)).status).toBe(200);
    expect((await fetchFile("company/00000000-0000-4000-8000-000000000000.png")).status).toBe(404);
    expect((await fetchFile("../../.env.local")).status).toBe(404);

    await signInAs(FLOOR);
    expect((await fetchFile(row.storageKey)).status).toBe(403);
    setRequestToken(null);
    expect((await fetchFile(row.storageKey)).status).toBe(401);

    // 소개서에 로고가 들어간다(그림 1개).
    await signInAs(ADMIN_MANAGER);
    const data = await getBrochureData({ asOf: TODAY, canViewAmount: true }, testDb());
    expect(data.logo).toEqual({ storageKey: row.storageKey });
    const pdfWithLogo = Buffer.from(await (await profilePdf()).arrayBuffer());

    // 바꾸면 이전 행과 파일이 지워지고 이전 주소는 404 가 된다.
    expect(await uploadCompanyLogoAction(null, form({ file: pngFile("둘째.png", [80, 80]) }))).toMatchObject({ ok: true });
    const rows = await testDb().select().from(attachment);
    expect(rows).toHaveLength(1);
    expect(rows[0].storageKey).not.toBe(row.storageKey);
    expect(existsSync(path.join(storageDir, row.storageKey))).toBe(false);
    expect((await fetchFile(row.storageKey)).status).toBe(404);
    expect((await fetchFile(rows[0].storageKey)).status).toBe(200);

    // 지우면 행과 파일이 함께 사라지고 PDF 가 작아진다(그림이 빠진다).
    expect(await removeCompanyLogoAction(null, new FormData())).toEqual({ ok: true, message: "로고를 지웠습니다." });
    expect(await testDb().select().from(attachment)).toHaveLength(0);
    expect(await getFile(rows[0].storageKey)).toBeNull();
    const pdfWithoutLogo = Buffer.from(await (await profilePdf()).arrayBuffer());
    expect(pdfWithoutLogo.length).toBeLessThan(pdfWithLogo.length);
    expect((await audits("attachment")).map((a) => a.action)).toEqual(["create", "update", "delete"]);
  });

  it("형식은 파일 내용으로 판별한다: 그림이 아닌 파일·너무 큰 파일·빈 파일은 거부", async () => {
    const { uploadCompanyLogoAction } = await actions();
    await signInAs(ADMIN_MANAGER);
    const upload = (file: File) => uploadCompanyLogoAction(null, form({ file }));

    // 이름과 형식을 그림이라고 속여도 내용이 그림이 아니면 거부한다.
    expect(await upload(new File(["<script>alert(1)</script>"], "logo.png", { type: "image/png" }))).toEqual({ ok: false, error: "PNG·JPG 파일만 올릴 수 있습니다." });
    // 로고에는 PDF 를 올릴 수 없다.
    expect(await upload(new File(["%PDF-1.7 sample"], "logo.pdf", { type: "application/pdf" }))).toEqual({ ok: false, error: "PNG·JPG 파일만 올릴 수 있습니다." });
    expect(await upload(new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "big.png", { type: "image/png" }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("파일이 너무 큽니다"),
    });
    expect(await upload(new File([], "empty.png", { type: "image/png" }))).toEqual({ ok: false, error: "파일을 선택해 주세요." });
    expect(await uploadCompanyLogoAction(null, new FormData())).toEqual({ ok: false, error: "파일을 선택해 주세요." });
    expect(await testDb().select().from(attachment)).toHaveLength(0);
  });

  it("인증서 사본(PDF 가능)은 인증을 지우면 함께 지워지고, 제품 사진은 품목 행을 건드리지 않고 소개서에 들어간다", async () => {
    const { saveCertificationAction, uploadCertificateAction, deleteCertificationAction, uploadItemPhotoAction, removeItemPhotoAction } = await actions();
    await signInAs(ADMIN_MANAGER);
    expect(await saveCertificationAction(null, form({ name: "[샘플] 사본 있는 인증", showInBrochure: "on" }))).toMatchObject({ ok: true });
    const [cert] = await testDb().select().from(certification);

    expect(await uploadCertificateAction(null, form({ id: "999999", file: pngFile() }))).toEqual({ ok: false, error: "인증을 찾을 수 없습니다." });
    const pdfCopy = new File(["%PDF-1.7\n[샘플] 인증서 사본"], "[샘플] 인증서.pdf", { type: "application/pdf" });
    expect(await uploadCertificateAction(null, form({ id: String(cert.id), file: pdfCopy }))).toEqual({ ok: true, message: "인증서 사본을 올렸습니다." });
    const [copy] = await testDb().select().from(attachment).where(eq(attachment.ownerTable, "certification"));
    expect(copy).toMatchObject({ ownerId: cert.id, kind: "certificate", mimeType: "application/pdf" });
    expect(copy.storageKey).toMatch(/^certification\/[0-9a-f-]{36}\.pdf$/);
    expect((await listCertifications(TODAY, testDb()))[0].file).toMatchObject({ storageKey: copy.storageKey, fileName: "[샘플] 인증서.pdf" });
    const served = await fetchFile(copy.storageKey);
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("application/pdf");
    // PDF 는 앱과 같은 출처의 화면 안에서 열지 않고 내려받게 한다. 모든 첨부 응답은 스크립트·하위 요청을 막는 CSP 를 단다.
    expect(served.headers.get("Content-Disposition")).toMatch(/^attachment; /);
    expect(served.headers.get("Content-Security-Policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");

    expect(await deleteCertificationAction(null, form({ id: String(cert.id) }))).toMatchObject({ ok: true });
    expect(await testDb().select().from(attachment)).toHaveLength(0);
    expect(existsSync(path.join(storageDir, copy.storageKey))).toBe(false);
    expect((await fetchFile(copy.storageKey)).status).toBe(404);

    // 제품 사진
    const [product] = await testDb()
      .insert(item)
      .values({ code: "T-1", name: "[샘플] 사진 올릴 제품", itemType: "finished", unit: "박스", showInBrochure: true })
      .returning();
    expect(await uploadItemPhotoAction(null, form({ id: "999999", file: pngFile() }))).toEqual({ ok: false, error: "품목을 찾을 수 없습니다." });
    expect(await uploadItemPhotoAction(null, form({ id: String(product.id), file: pdfCopy }))).toEqual({ ok: false, error: "PNG·JPG 파일만 올릴 수 있습니다." });
    expect(await uploadItemPhotoAction(null, form({ id: String(product.id), file: pngFile("제품.png") }))).toEqual({ ok: true, message: "제품 사진을 올렸습니다." });
    const [photo] = await testDb()
      .select()
      .from(attachment)
      .where(and(eq(attachment.ownerTable, "item"), eq(attachment.ownerId, product.id)));
    expect(photo.kind).toBe("brochure_photo");
    expect((await testDb().select().from(item).where(eq(item.id, product.id)))[0]).toEqual(product);
    expect(await audits("item")).toHaveLength(0);
    const data = await getBrochureData({ asOf: TODAY, canViewAmount: false }, testDb());
    expect(data.productGroups.flatMap((g) => g.products)).toEqual([{ name: "[샘플] 사진 올릴 제품", spec: null, text: null, photo: { storageKey: photo.storageKey } }]);
    expect((await profilePdf()).status).toBe(200);

    expect(await removeItemPhotoAction(null, form({ id: String(product.id) }))).toMatchObject({ ok: true });
    expect((await getBrochureData({ asOf: TODAY, canViewAmount: false }, testDb())).productGroups[0].products[0].photo).toBeNull();
  });

  it("회사소개서의 조직 및 부서별 담당자: 조직도의 현재 배정에서 오고, 공석·중지·끝난 배정은 빠지며, 설정으로 끌 수 있다", async () => {
    const db = testDb();
    const head = await createTestUser({ role: "manager", departmentFunction: "sales" });
    const staff = await createTestUser({ role: "staff", departmentFunction: null });
    const former = await createTestUser({ role: "staff", departmentFunction: null });
    await db.update(department).set({ name: "[샘플] 소개서 부서" }).where(eq(department.id, head.departmentId!));
    await db.update(employee).set({ name: "[샘플] 부서장 이름", jobTitle: "[샘플] 직위" }).where(eq(employee.id, head.employeeId!));
    await db.update(employee).set({ name: "[샘플] 담당자 이름", phone: "000-0000-0000", email: "sample@example.invalid" }).where(eq(employee.id, staff.employeeId!));
    await db.update(employee).set({ name: "[샘플] 전임자 이름" }).where(eq(employee.id, former.employeeId!));
    const positions = await db
      .insert(position)
      .values([
        { code: "BP-1", departmentId: head.departmentId!, name: "[샘플] 총괄 직무", isHead: true, sortOrder: 1 },
        { code: "BP-2", departmentId: head.departmentId!, name: "[샘플] 실무 직무", sortOrder: 2 },
        { code: "BP-3", departmentId: head.departmentId!, name: "[샘플] 공석 직무", sortOrder: 3 },
        { code: "BP-4", departmentId: head.departmentId!, name: "[샘플] 중지 직무", sortOrder: 4, isActive: false },
      ])
      .returning({ id: position.id });
    await db.insert(positionAssignment).values([
      { positionId: positions[0].id, employeeId: head.employeeId!, startedOn: "2026-11-01" },
      { positionId: positions[1].id, employeeId: former.employeeId!, startedOn: "2026-10-01", endedOn: "2026-11-01" },
      { positionId: positions[1].id, employeeId: staff.employeeId!, startedOn: "2026-11-01" },
      { positionId: positions[3].id, employeeId: former.employeeId!, startedOn: "2026-11-01" },
    ]);

    const expected = [
      { department: "[샘플] 소개서 부서", position: "[샘플] 총괄 직무", role: "부서장", holder: "[샘플] 부서장 이름", jobTitle: "[샘플] 직위" },
      { department: "[샘플] 소개서 부서", position: "[샘플] 실무 직무", role: null, holder: "[샘플] 담당자 이름", jobTitle: null },
    ];
    expect((await getBrochureData({ asOf: TODAY, canViewAmount: false }, db)).organization).toEqual(expected);

    await signInAs(SALES_STAFF);
    const shown = await profilePdfText();
    for (const text of ["조직 및 부서별 담당자", "[샘플] 총괄 직무", "부서장", "[샘플] 부서장 이름", "[샘플] 직위", "[샘플] 실무 직무", "[샘플] 담당자 이름"]) {
      expect(shown, text).toContain(squash(text));
    }
    // 공석·중지 직무·전임자·직원 연락처는 밖으로 나가지 않는다.
    for (const text of ["[샘플] 공석 직무", "[샘플] 중지 직무", "[샘플] 전임자 이름", "000-0000-0000", "sample@example.invalid"]) {
      expect(shown, text).not.toContain(squash(text));
    }

    // 끄기: company.edit 만 할 수 있다. 끄면 구역이 제목까지 빠진다.
    const { saveBrochureOptionsAction } = await actions();
    expect(await saveBrochureOptionsAction(null, form({}))).toEqual(FORBIDDEN);
    expect(await getBrochureIncludeOrg(db)).toBe(true);
    const adminId = await signInAs(ADMIN_MANAGER);
    expect(await saveBrochureOptionsAction(null, form({}))).toEqual({ ok: true, message: "회사소개서에서 조직·담당자를 뺐습니다." });
    expect(await getBrochureIncludeOrg(db)).toBe(false);
    expect((await getBrochureData({ asOf: TODAY, canViewAmount: false }, db)).organization).toEqual([]);
    const hidden = await profilePdfText();
    expect(hidden).not.toContain(squash("조직 및 부서별 담당자"));
    expect(hidden).not.toContain(squash("[샘플] 부서장 이름"));
    expect((await audits("app_setting")).filter((a) => (a.after as { value?: unknown }).value === false)).toEqual([
      { action: "update", userId: adminId, before: { value: true }, after: { value: false } },
    ]);
    // 같은 값으로 다시 저장하면 감사 기록이 늘지 않는다. 다시 켜면 돌아온다.
    await saveBrochureOptionsAction(null, form({}));
    expect((await audits("app_setting")).filter((a) => typeof (a.after as { value?: unknown }).value === "boolean")).toHaveLength(1);
    expect(await saveBrochureOptionsAction(null, form({ includeOrg: "on" }))).toEqual({ ok: true, message: "회사소개서에 조직·담당자를 넣습니다." });
    expect((await getBrochureData({ asOf: TODAY, canViewAmount: false }, db)).organization).toEqual(expected);
  });

  it("올리기 트랜잭션이 실패하면 방금 쓴 파일을 지운다(주인 없는 파일이 남지 않는다)", async () => {
    const { runUpload } = await import("@/lib/storage");
    const { setCompanyLogo } = await import("@/modules/company/service");
    const filesIn = (folder: string) => (existsSync(path.join(storageDir, folder)) ? readdirSync(path.join(storageDir, folder)) : []);
    const before = filesIn("company");
    const data = new Uint8Array(await pngFile().arrayBuffer());

    let writtenDuringTx: string[] = [];
    await expect(
      runUpload((written) =>
        testDb().transaction(async (tx) => {
          await setCompanyLogo(tx, { actor: null, file: { name: "실패할 로고.png", data }, written });
          // 파일은 이미 디스크에 있다. 이 뒤에 커밋이 실패하는 상황을 만든다.
          writtenDuringTx = [...written];
          expect(writtenDuringTx).toHaveLength(1);
          expect(existsSync(path.join(storageDir, writtenDuringTx[0]))).toBe(true);
          throw new Error("커밋 실패");
        }),
      ),
    ).rejects.toThrow("커밋 실패");
    expect(await testDb().select().from(attachment)).toHaveLength(0);
    expect(existsSync(path.join(storageDir, writtenDuringTx[0]))).toBe(false);
    expect(filesIn("company")).toEqual(before);

    // 성공하면 파일이 남는다.
    const { storageKey } = await runUpload((written) => testDb().transaction((tx) => setCompanyLogo(tx, { actor: null, file: { name: "로고.png", data }, written })));
    expect(existsSync(path.join(storageDir, storageKey))).toBe(true);
  });

  it("같은 대상에 두 사람이 동시에 올려도 첨부 행과 파일은 하나만 남는다", async () => {
    const { removeFiles, runUpload } = await import("@/lib/storage");
    const { setItemBrochurePhoto } = await import("@/modules/company/service");
    const [product] = await testDb().insert(item).values({ code: "T-1", name: "[샘플] 동시 올리기 제품", itemType: "finished", unit: "박스" }).returning();
    const upload = (name: string, hold?: Promise<void>, started?: () => void) =>
      runUpload((written) =>
        testDb().transaction(async (tx) => {
          const result = await setItemBrochurePhoto(tx, { actor: null, file: { name, data: new Uint8Array(await pngFile(name).arrayBuffer()) }, itemId: product.id, written });
          started?.();
          await hold;
          return result;
        }),
      );

    // 첫 번째가 행을 넣고 아직 커밋하지 않은 동안 두 번째가 들어온다. 두 번째는 첫 번째가 끝날 때까지 기다려야 한다.
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => (firstStarted = resolve));
    const first = upload("첫째.png", hold, firstStarted);
    await started;
    const second = upload("둘째.png");
    second.catch(() => undefined);
    try {
      await waitForLockWaiters(1);
    } finally {
      release();
    }
    const results = await Promise.all([first, second]);
    for (const result of results) await removeFiles(result.replacedKeys);

    const rows = await testDb().select().from(attachment).where(and(eq(attachment.ownerTable, "item"), eq(attachment.ownerId, product.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0].fileName).toBe("둘째.png");
    expect(results[1].replacedKeys).toEqual([results[0].storageKey]);
    expect(existsSync(path.join(storageDir, results[0].storageKey))).toBe(false);
    expect(existsSync(path.join(storageDir, results[1].storageKey))).toBe(true);
  });

  it("볼 권한이 등록되지 않은 owner_table 의 첨부는 대표에게도 주지 않는다", async () => {
    const { putFile } = await import("@/lib/storage");
    await signInAs({ role: "ceo", departmentFunction: null });
    const storageKey = "misc/11111111-1111-4111-8111-111111111111.png";
    await putFile(storageKey, makeSamplePng(8, 8, [[0, 0, 0], [255, 255, 255]]));
    await testDb().insert(attachment).values({ ownerTable: "unregistered_table", ownerId: 1, kind: "x", storageKey, fileName: "x.png", mimeType: "image/png", sizeBytes: 1 });
    expect((await fetchFile(storageKey)).status).toBe(403);

    // 행은 있는데 파일이 없으면 404
    const missingKey = "company/22222222-2222-4222-8222-222222222222.png";
    await testDb().insert(attachment).values({ ownerTable: "company_profile", ownerId: 1, kind: "logo", storageKey: missingKey, fileName: "x.png", mimeType: "image/png", sizeBytes: 1 });
    expect((await fetchFile(missingKey)).status).toBe(404);
    // 그 로고가 걸려 있어도 소개서는 만들어진다(그림만 빠진다).
    expect((await profilePdf()).status).toBe(200);
  });

  it("내려받기 주소는 attachment, 보기 주소는 inline 이고 한글 파일 이름을 준다", async () => {
    await signInAs(SALES_STAFF);
    const inline = await profilePdf();
    expect(inline.headers.get("Content-Disposition")).toMatch(/^inline; filename="company-profile\.pdf"; filename\*=UTF-8''/);
    expect(inline.headers.get("Cache-Control")).toBe("no-store");
    const download = await profilePdf("?download=1");
    const disposition = download.headers.get("Content-Disposition") ?? "";
    expect(disposition).toMatch(/^attachment; /);
    expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1])).toBe(`(주)알앤알코리아 회사소개서 ${TODAY}.pdf`);
    // 머리글 값은 ASCII 이고 괄호도 인코딩한다.
    expect(disposition).toMatch(/^[\x20-\x7e]+$/);
    expect(disposition.split("filename*=UTF-8''")[1]).toMatch(/^%28/);
  });
});
