import type { Metadata } from "next";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { ITEM_TYPES, PARTNER_REGIONS } from "@/db/schema";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { today } from "@/lib/clock";
import { PartnerMaster } from "@/modules/company/components/partner-master";
import { PARTNER_KIND_FILTERS, searchPartners } from "@/modules/company/queries";
import { ItemMaster } from "@/modules/inventory/components/item-master";
import { WarehouseMaster } from "@/modules/inventory/components/warehouse-master";
import { searchItems, searchWarehouses } from "@/modules/inventory/queries";
import { FilterBar, type FilterSelect } from "@/modules/master/components/filter-bar";
import { ImportPanel } from "@/modules/master/components/import-panel";
import { IMPORT_KINDS } from "@/modules/master/import-format";
import { ACTIVE_FILTERS, firstParam, idParam, pickParam } from "@/modules/master/filters";
import { EMPLOYEE_STATUS_LABELS, ITEM_TYPE_LABELS, PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { DepartmentMaster } from "@/modules/org/components/department-master";
import { EmployeeMaster } from "@/modules/org/components/employee-master";
import { EMPLOYEE_STATUS_FILTERS, listDepartmentOptions, searchDepartments, searchEmployees } from "@/modules/org/queries";

export const metadata: Metadata = { title: "기준정보" };

const TAB_KEYS = ["departments", "employees", "partners", "items", "warehouses", "import"] as const;

const TABS: TabItem[] = [
  { key: "departments", label: "부서" },
  { key: "employees", label: "직원" },
  { key: "partners", label: "거래처" },
  { key: "items", label: "품목" },
  { key: "warehouses", label: "창고" },
];

const ACTIVE_OPTIONS = [
  { value: "all", label: "상태 전체" },
  { value: "active", label: "사용" },
  { value: "inactive", label: "사용 안 함" },
];

function activeSelect(value: string): FilterSelect {
  return { name: "status", label: "상태", value, options: ACTIVE_OPTIONS };
}

export default async function MasterPage({ searchParams }: PageProps<"/master">) {
  const user = await requireOfficeUser();
  if (!can(user, "master.view")) return <Forbidden />;

  const params = await searchParams;
  // 가져오기(M11) 탭은 import.run 권한자에게만 나온다. 권한 없이 주소로 들어오면 첫 탭을 보여 준다.
  const canImport = can(user, "import.run");
  const picked = pickTab(params.tab, TAB_KEYS, "departments");
  const tab = picked === "import" && !canImport ? "departments" : picked;
  const tabs = canImport ? [...TABS, { key: "import", label: "가져오기" }] : TABS;
  const q = firstParam(params.q);
  const canEdit = can(user, "master.edit");

  let content: React.ReactNode;
  if (tab === "departments") {
    const status = pickParam(params.status, ACTIVE_FILTERS, "all");
    const rows = await searchDepartments({ q, status });
    content = (
      <DepartmentMaster
        rows={rows}
        canEdit={canEdit}
        filter={<FilterBar tab={tab} q={q} placeholder="부서 코드·부서명" selects={[activeSelect(status)]} />}
      />
    );
  } else if (tab === "employees") {
    const status = pickParam(params.status, EMPLOYEE_STATUS_FILTERS, "all");
    const departmentId = idParam(params.department);
    const [rows, departments, todayStr] = await Promise.all([
      searchEmployees({ q, status, departmentId }),
      listDepartmentOptions(),
      today(),
    ]);
    const selects: FilterSelect[] = [
      {
        name: "department",
        label: "부서",
        value: departmentId === null ? "" : String(departmentId),
        options: [{ value: "", label: "부서 전체" }, ...departments.map((d) => ({ value: String(d.id), label: d.name }))],
      },
      {
        name: "status",
        label: "재직 상태",
        value: status,
        options: [
          { value: "all", label: "상태 전체" },
          { value: "current", label: "재직·휴직" },
          { value: "active", label: EMPLOYEE_STATUS_LABELS.active },
          { value: "on_leave", label: EMPLOYEE_STATUS_LABELS.on_leave },
          { value: "resigned", label: EMPLOYEE_STATUS_LABELS.resigned },
        ],
      },
    ];
    content = (
      <EmployeeMaster
        rows={rows}
        departments={departments}
        canEdit={canEdit}
        canManageUsers={can(user, "user.manage")}
        currentUserId={user.id}
        today={todayStr}
        filter={<FilterBar tab={tab} q={q} placeholder="사번·이름" selects={selects} />}
      />
    );
  } else if (tab === "partners") {
    const status = pickParam(params.status, ACTIVE_FILTERS, "all");
    const kind = pickParam(params.kind, PARTNER_KIND_FILTERS, "all");
    const region = pickParam(params.region, ["all", ...PARTNER_REGIONS] as const, "all");
    const rows = await searchPartners({ q, status, kind, region });
    const selects: FilterSelect[] = [
      {
        name: "kind",
        label: "거래 유형",
        value: kind,
        options: [
          { value: "all", label: "유형 전체" },
          { value: "customer", label: "매출처" },
          { value: "supplier", label: "매입처" },
        ],
      },
      {
        name: "region",
        label: "국내·해외",
        value: region,
        options: [{ value: "all", label: "국내·해외 전체" }, ...PARTNER_REGIONS.map((r) => ({ value: r, label: PARTNER_REGION_LABELS[r] }))],
      },
      activeSelect(status),
    ];
    content = (
      <PartnerMaster rows={rows} canEdit={canEdit} filter={<FilterBar tab={tab} q={q} placeholder="거래처 코드·거래처명" selects={selects} />} />
    );
  } else if (tab === "items") {
    const status = pickParam(params.status, ACTIVE_FILTERS, "all");
    const itemType = pickParam(params.type, ["all", ...ITEM_TYPES] as const, "all");
    const rows = await searchItems({ q, status, itemType });
    const selects: FilterSelect[] = [
      {
        name: "type",
        label: "품목 유형",
        value: itemType,
        options: [{ value: "all", label: "유형 전체" }, ...ITEM_TYPES.map((t) => ({ value: t, label: ITEM_TYPE_LABELS[t] }))],
      },
      activeSelect(status),
    ];
    content = (
      <ItemMaster rows={rows} canEdit={canEdit} filter={<FilterBar tab={tab} q={q} placeholder="코드·품목명·분류·바코드" selects={selects} />} />
    );
  } else if (tab === "import") {
    // 기초재고는 원장을 쓰므로 inventory.opening 이 있을 때만 고를 수 있다.
    content = <ImportPanel kinds={IMPORT_KINDS.filter((k) => k !== "opening" || can(user, "inventory.opening"))} />;
  } else {
    const status = pickParam(params.status, ACTIVE_FILTERS, "all");
    const rows = await searchWarehouses({ q, status });
    content = (
      <WarehouseMaster
        rows={rows}
        canEdit={canEdit}
        filter={<FilterBar tab={tab} q={q} placeholder="창고 코드·창고명" selects={[activeSelect(status)]} />}
      />
    );
  }

  return (
    <>
      <PageHeader title="기준정보" description="부서·직원·거래처·품목·창고" />
      <LinkTabs tabs={tabs} current={tab} basePath="/master" />
      {content}
    </>
  );
}
