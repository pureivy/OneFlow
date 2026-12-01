import { eq, sql } from "drizzle-orm";
import {
  appSetting,
  appUser,
  department,
  employee,
  item,
  itemBarcode,
  partner,
  position,
  positionAssignment,
  warehouse,
  type DepartmentFunction,
  type ItemType,
  type Role,
  type StorageCondition,
} from "@/db/schema";
import { hashSecret } from "@/lib/auth-core";
import type { Db, Tx } from "@/lib/db";
import { COMPANY_NAME_KEY, DEFAULT_COMPANY_NAME } from "@/lib/settings";
import { seedCompany } from "./company";
import { seedInventory } from "./inventory";
import { seedProduction } from "./production";
import { seedSales } from "./sales";
import { seedShipping } from "./shipping";
import { seedWork } from "./work";

/**
 * 기본 시드(멱등). 회사명만 실제 값이고 나머지는 전부 [샘플] 이다.
 * - 자연키(code, employee_no, login_id)로 upsert 한다. 두 번 실행해도 행 수와 내용이 같다.
 * - 비밀번호·PIN 해시는 계정·직원을 처음 만들 때만 쓴다(이미 있으면 덮어쓰지 않는다).
 * - 이 파일은 공용 마스터(부서·직원·계정·직무·거래처·품목·창고)만 넣는다. 모듈별 데이터는 아래 파일이 맡는다(갈래별 구역).
 *     company.ts   seedCompany   — 회사정보(M1)
 *     work.ts      seedWork      — 업무분장·매뉴얼(M2 → M3)
 *     inventory.ts seedInventory — BOM, 기초재고(M4. 기초재고는 M4 갈래가 postMovement 로 채운다)
 *     sales.ts     seedSales     — 거래처별 판매 단가(M5)
 *     production.ts seedProduction — 품질 점검 항목(M6 → M7)
 *     shipping.ts  seedShipping  — 출고·물류(M9. 지금은 넣는 행 없음)
 */
export type SeedOptions = {
  /** 샘플 계정 전체의 초기 비밀번호(.env.local 의 SEED_PASSWORD) */
  password: string;
  /** 샘플 현장 작업자의 4자리 PIN(.env.local 의 SEED_PIN) */
  pin: string;
  /** 직무 배정 시작일 "YYYY-MM-DD" */
  startedOn: string;
};

export const SEED_DEPARTMENTS: { code: string; name: string; function: DepartmentFunction; sortOrder: number }[] = [
  { code: "D10", name: "[샘플] 영업팀", function: "sales", sortOrder: 10 },
  { code: "D20", name: "[샘플] 생산팀", function: "production", sortOrder: 20 },
  { code: "D30", name: "[샘플] 물류팀", function: "logistics", sortOrder: 30 },
  { code: "D40", name: "[샘플] 관리팀", function: "admin", sortOrder: 40 },
];

type SeedEmployee = {
  employeeNo: string;
  name: string;
  departmentCode: string | null;
  jobTitle: string;
  /** 계정을 만들지 않는 직원은 null */
  role: Role | null;
  isAdmin?: boolean;
  isFieldWorker?: boolean;
  /** 맡는 직무 코드 */
  positionCode?: string;
};

/** 사번 형식: S + 부서 2자리 + 순번 2자리(대표는 S0001). 로그인 ID 와 같다. */
export const SEED_EMPLOYEES: SeedEmployee[] = [
  { employeeNo: "S0001", name: "[샘플] 대표", departmentCode: null, jobTitle: "대표", role: "ceo" },
  { employeeNo: "S1001", name: "[샘플] 영업팀장", departmentCode: "D10", jobTitle: "팀장", role: "manager", positionCode: "P10-00" },
  { employeeNo: "S1002", name: "[샘플] 영업 직원", departmentCode: "D10", jobTitle: "사원", role: "staff", positionCode: "P10-01" },
  { employeeNo: "S2001", name: "[샘플] 생산팀장", departmentCode: "D20", jobTitle: "팀장", role: "manager", positionCode: "P20-00" },
  { employeeNo: "S2002", name: "[샘플] 생산 직원", departmentCode: "D20", jobTitle: "사원", role: "staff", positionCode: "P20-01" },
  { employeeNo: "S2011", name: "[샘플] 현장 작업자 1", departmentCode: "D20", jobTitle: "작업자", role: null, isFieldWorker: true },
  { employeeNo: "S2012", name: "[샘플] 현장 작업자 2", departmentCode: "D20", jobTitle: "작업자", role: null, isFieldWorker: true },
  { employeeNo: "S3001", name: "[샘플] 물류팀장", departmentCode: "D30", jobTitle: "팀장", role: "manager", positionCode: "P30-00" },
  { employeeNo: "S3002", name: "[샘플] 물류 직원", departmentCode: "D30", jobTitle: "사원", role: "staff", positionCode: "P30-01" },
  { employeeNo: "S4001", name: "[샘플] 관리팀장", departmentCode: "D40", jobTitle: "팀장", role: "manager", isAdmin: true, positionCode: "P40-00" },
  { employeeNo: "S4002", name: "[샘플] 관리 직원", departmentCode: "D40", jobTitle: "사원", role: "staff", positionCode: "P40-01" },
];

/** 현장 단말 계정(직원 없음, 장기 로그인) */
export const SEED_FLOOR_TERMINAL = { loginId: "PAD01", displayName: "[샘플] 현장 단말 1" };

export const SEED_POSITIONS: { code: string; departmentCode: string; name: string; isHead: boolean; sortOrder: number }[] = [
  { code: "P10-00", departmentCode: "D10", name: "[샘플] 영업팀장", isHead: true, sortOrder: 0 },
  { code: "P10-01", departmentCode: "D10", name: "[샘플] 영업 담당", isHead: false, sortOrder: 1 },
  { code: "P20-00", departmentCode: "D20", name: "[샘플] 생산팀장", isHead: true, sortOrder: 0 },
  { code: "P20-01", departmentCode: "D20", name: "[샘플] 생산 담당", isHead: false, sortOrder: 1 },
  { code: "P30-00", departmentCode: "D30", name: "[샘플] 물류팀장", isHead: true, sortOrder: 0 },
  { code: "P30-01", departmentCode: "D30", name: "[샘플] 물류 담당", isHead: false, sortOrder: 1 },
  { code: "P40-00", departmentCode: "D40", name: "[샘플] 관리팀장", isHead: true, sortOrder: 0 },
  { code: "P40-01", departmentCode: "D40", name: "[샘플] 관리 담당", isHead: false, sortOrder: 1 },
];

export const SEED_PARTNERS = [
  { code: "C001", name: "[샘플] 거래처 A", region: "domestic" as const, isCustomer: true, isSupplier: false, currency: "KRW", country: "KR", showInBrochure: true },
  { code: "C002", name: "[샘플] 해외 거래처 B", region: "overseas" as const, isCustomer: true, isSupplier: false, currency: "USD", country: null, showInBrochure: true },
  { code: "V001", name: "[샘플] 공급처 C", region: "domestic" as const, isCustomer: false, isSupplier: true, currency: "KRW", country: "KR", showInBrochure: false },
];

/** 안전재고는 docs/plan.md 5절 시작 상태: 제품 50, A 100, B 50, 포장재 300 */
export const SEED_ITEMS: {
  code: string;
  name: string;
  itemType: ItemType;
  category: string;
  unit: string;
  storageCondition: StorageCondition;
  safetyStock: string;
  shelfLifeDays: number | null;
  showInBrochure: boolean;
  brochureText: string | null;
  barcode: string;
}[] = [
  { code: "FG-001", name: "[샘플] 제품 1", itemType: "finished", category: "[샘플] 냉동식품", unit: "박스", storageCondition: "frozen", safetyStock: "50.000", shelfLifeDays: 365, showInBrochure: true, brochureText: "[샘플] 제품 1 소개 문구", barcode: "10000001" },
  { code: "FG-002", name: "[샘플] 제품 2", itemType: "finished", category: "[샘플] 냉장식품", unit: "박스", storageCondition: "chilled", safetyStock: "0.000", shelfLifeDays: 30, showInBrochure: true, brochureText: "[샘플] 제품 2 소개 문구", barcode: "10000002" },
  { code: "SF-001", name: "[샘플] 반제품 1", itemType: "semi", category: "[샘플] 반제품", unit: "kg", storageCondition: "chilled", safetyStock: "0.000", shelfLifeDays: 7, showInBrochure: false, brochureText: null, barcode: "20000001" },
  { code: "RM-001", name: "[샘플] 원재료 A", itemType: "raw", category: "[샘플] 원재료", unit: "kg", storageCondition: "chilled", safetyStock: "100.000", shelfLifeDays: 90, showInBrochure: false, brochureText: null, barcode: "30000001" },
  { code: "SM-001", name: "[샘플] 부재료 B", itemType: "sub", category: "[샘플] 부재료", unit: "kg", storageCondition: "ambient", safetyStock: "50.000", shelfLifeDays: 180, showInBrochure: false, brochureText: null, barcode: "40000001" },
  { code: "PK-001", name: "[샘플] 포장재 박스", itemType: "packaging", category: "박스", unit: "개", storageCondition: "ambient", safetyStock: "300.000", shelfLifeDays: null, showInBrochure: false, brochureText: null, barcode: "50000001" },
];

export const SEED_WAREHOUSES: { code: string; name: string; storageCondition: StorageCondition }[] = [
  { code: "WH-F", name: "[샘플] 냉동 창고", storageCondition: "frozen" },
  { code: "WH-C", name: "[샘플] 냉장 창고", storageCondition: "chilled" },
  { code: "WH-A", name: "[샘플] 상온 창고", storageCondition: "ambient" },
];

function assertSeedOptions(options: SeedOptions): void {
  if (!options.password || options.password.length < 8) {
    throw new Error("SEED_PASSWORD 가 없거나 8자 미만입니다(.env.local 확인).");
  }
  if (!/^\d{4}$/.test(options.pin)) throw new Error("SEED_PIN 은 숫자 4자리여야 합니다(.env.local 확인).");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.startedOn)) throw new Error("startedOn 은 YYYY-MM-DD 형식이어야 합니다.");
}

async function seedInTx(tx: Tx, options: SeedOptions): Promise<void> {
  // 동시에 두 번 실행돼도 직렬로 처리되게 한다.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('oneflow_seed_base'))`);

  await tx.insert(appSetting).values({ key: COMPANY_NAME_KEY, value: DEFAULT_COMPANY_NAME }).onConflictDoNothing();

  const departmentIds = new Map<string, number>();
  for (const d of SEED_DEPARTMENTS) {
    const [row] = await tx
      .insert(department)
      .values(d)
      .onConflictDoUpdate({ target: department.code, set: { name: d.name, function: d.function, sortOrder: d.sortOrder } })
      .returning({ id: department.id });
    departmentIds.set(d.code, row.id);
  }

  const positionIds = new Map<string, number>();
  for (const p of SEED_POSITIONS) {
    const values = {
      code: p.code,
      departmentId: departmentIds.get(p.departmentCode)!,
      name: p.name,
      isHead: p.isHead,
      sortOrder: p.sortOrder,
    };
    const [row] = await tx
      .insert(position)
      .values(values)
      .onConflictDoUpdate({ target: position.code, set: { name: p.name, sortOrder: p.sortOrder } })
      .returning({ id: position.id });
    positionIds.set(p.code, row.id);
  }

  // 해시는 새로 만들 행이 있을 때만 계산한다(느리고, 기존 값을 덮지 않으므로).
  let passwordHash: string | null = null;
  let pinHash: string | null = null;

  for (const e of SEED_EMPLOYEES) {
    const departmentId = e.departmentCode ? departmentIds.get(e.departmentCode)! : null;
    const existing = await tx.select({ id: employee.id }).from(employee).where(eq(employee.employeeNo, e.employeeNo)).limit(1);
    let employeeId: number;
    if (existing.length > 0) {
      employeeId = existing[0].id;
      await tx
        .update(employee)
        .set({ name: e.name, departmentId, jobTitle: e.jobTitle, isFieldWorker: e.isFieldWorker ?? false })
        .where(eq(employee.id, employeeId));
    } else {
      if (e.isFieldWorker) pinHash ??= await hashSecret(options.pin);
      const [row] = await tx
        .insert(employee)
        .values({
          employeeNo: e.employeeNo,
          name: e.name,
          departmentId,
          jobTitle: e.jobTitle,
          hiredOn: options.startedOn,
          isFieldWorker: e.isFieldWorker ?? false,
          pinHash: e.isFieldWorker ? pinHash : null,
        })
        .returning({ id: employee.id });
      employeeId = row.id;
    }

    if (e.role) {
      const account = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, e.employeeNo)).limit(1);
      if (account.length === 0) {
        passwordHash ??= await hashSecret(options.password);
        await tx.insert(appUser).values({
          loginId: e.employeeNo,
          employeeId,
          passwordHash,
          role: e.role,
          isAdmin: e.isAdmin ?? false,
          // 샘플 계정은 바로 쓸 수 있게 둔다. 화면에서 새로 만드는 계정은 기본값(true)으로 첫 로그인 때 변경을 강제한다.
          mustChangePassword: false,
        });
      }
    }

    if (e.positionCode) {
      const positionId = positionIds.get(e.positionCode)!;
      // 담당 이력이 하나도 없는 직무에만 넣는다. 화면에서 공석으로 만들었거나 다른 사람에게 넘긴 직무에
      // 시드를 다시 돌려도 원래 담당자가 되살아나지 않는다(되살리면 시작일이 지난 이력과 겹친다).
      const history = await tx
        .select({ id: positionAssignment.id })
        .from(positionAssignment)
        .where(sql`${positionAssignment.positionId} = ${positionId} and ${positionAssignment.assignmentRole} = 'primary'`)
        .limit(1);
      if (history.length === 0) {
        await tx.insert(positionAssignment).values({ positionId, employeeId, startedOn: options.startedOn });
      }
    }
  }

  const terminal = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, SEED_FLOOR_TERMINAL.loginId)).limit(1);
  if (terminal.length === 0) {
    passwordHash ??= await hashSecret(options.password);
    await tx.insert(appUser).values({
      loginId: SEED_FLOOR_TERMINAL.loginId,
      displayName: SEED_FLOOR_TERMINAL.displayName,
      employeeId: null,
      passwordHash,
      role: "floor",
      mustChangePassword: false,
    });
  }

  for (const p of SEED_PARTNERS) {
    await tx
      .insert(partner)
      .values(p)
      .onConflictDoUpdate({
        target: partner.code,
        set: { name: p.name, region: p.region, isCustomer: p.isCustomer, isSupplier: p.isSupplier, currency: p.currency },
      });
  }

  for (const { barcode, ...values } of SEED_ITEMS) {
    const [row] = await tx
      .insert(item)
      .values(values)
      .onConflictDoUpdate({
        target: item.code,
        set: {
          name: values.name,
          itemType: values.itemType,
          category: values.category,
          unit: values.unit,
          storageCondition: values.storageCondition,
          safetyStock: values.safetyStock,
          shelfLifeDays: values.shelfLifeDays,
        },
      })
      .returning({ id: item.id });
    await tx.insert(itemBarcode).values({ itemId: row.id, barcode }).onConflictDoNothing({ target: itemBarcode.barcode });
  }

  for (const w of SEED_WAREHOUSES) {
    await tx
      .insert(warehouse)
      .values(w)
      .onConflictDoUpdate({ target: warehouse.code, set: { name: w.name, storageCondition: w.storageCondition } });
  }

  // ── 모듈별 기본 시드(갈래 구역). 순서: 공용 마스터가 먼저 있어야 한다. ──
  await seedCompany(tx);
  await seedWork(tx, options);
  await seedInventory(tx, options);
  await seedSales(tx);
  await seedProduction(tx);
  await seedShipping(tx);
}

export async function seedBase(db: Db, options: SeedOptions): Promise<void> {
  assertSeedOptions(options);
  await db.transaction((tx) => seedInTx(tx, options));
}
