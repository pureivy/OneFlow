import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import { can, canForDepartment } from "@/lib/authz";
import { idParam } from "@/modules/master/filters";
import { PositionEditor } from "@/modules/org/components/position-editor";
import { getOrgChart, listPendingAcknowledgements } from "@/modules/org/position-queries";
import { ManualEditor } from "@/modules/work/components/manual-editor";
import { countDutiesAndManuals, listDepartmentManuals, listEmployeeDuties } from "@/modules/work/queries";

export const metadata: Metadata = { title: "조직·직무" };

const TAB_KEYS = ["org", "people"] as const;
const TABS: TabItem[] = [
  { key: "org", label: "조직도" },
  { key: "people", label: "직원별 담당업무" },
];

export default async function DutiesPage({ searchParams }: PageProps<"/duties">) {
  const user = await requireOfficeUser();
  if (!can(user, "duty.view")) return <Forbidden />;

  const params = await searchParams;
  const tab = pickTab(params.tab, TAB_KEYS, "org");
  const pending = user.employeeId === null ? [] : await listPendingAcknowledgements(user.employeeId);

  return (
    <>
      <PageHeader title="조직·직무" description="부서별 직무와 담당자, 업무분장, 매뉴얼" />
      {pending.length > 0 ? (
        <div className="mb-4 rounded-lg border border-line bg-warning-soft px-4 py-3 text-sm text-ink" data-testid="pending-acknowledge">
          <p className="font-medium">인수 확인이 필요한 직무가 있습니다.</p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {pending.map((p) => (
              <li key={p.assignmentId}>
                <Link href={`/duties/${p.positionId}`} className="font-medium text-primary underline underline-offset-2">{p.positionName}</Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <LinkTabs tabs={TABS} current={tab} basePath="/duties" />
      {tab === "org" ? <OrgChart user={user} /> : <PeopleDuties employeeId={idParam(params.employee)} />}
    </>
  );
}

async function OrgChart({ user }: { user: Awaited<ReturnType<typeof requireOfficeUser>> }) {
  const canEditAny = can(user, "duty.edit");
  const canEditManualAny = can(user, "manual.edit");
  const [chart, counts, departmentManuals] = await Promise.all([
    getOrgChart({ includeInactive: canEditAny }),
    countDutiesAndManuals(),
    listDepartmentManuals(),
  ]);
  if (chart.length === 0) {
    return <EmptyState title="등록된 부서가 없습니다" description="기준정보의 부서 탭에서 부서를 먼저 등록해 주세요." />;
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="org-chart">
      {chart.map((d) => {
        const canEdit = canForDepartment(user, "duty.edit", d.id);
        const canEditManual = canForDepartment(user, "manual.edit", d.id);
        // 다른 부서의 사용 중지 직무는 보여 줄 이유가 없다.
        const positions = d.positions.filter((p) => p.isActive || canEdit);
        const manuals = departmentManuals.get(d.id) ?? [];
        return (
          <Card key={d.id} data-testid={`department-${d.code}`}>
            <CardHeader
              title={d.name}
              description={d.headName ? `부서장 ${d.headName}` : d.hasHeadPosition ? "부서장 공석" : "부서장 직무 없음"}
              action={canEdit ? <PositionEditor departmentId={d.id} departmentName={d.name} label="직무 추가" /> : undefined}
            />
            <CardBody className="flex flex-col gap-4">
              {positions.length === 0 ? (
                <p className="text-sm text-muted">등록된 직무가 없습니다.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-line">
                  {positions.map((p) => {
                    const count = counts.get(p.id) ?? { duties: 0, manuals: 0 };
                    return (
                      <li key={p.id} className="py-2.5 first:pt-0 last:pb-0">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <Link href={`/duties/${p.id}`} className="text-sm font-medium break-words text-ink hover:underline">
                              {p.name}
                            </Link>
                            {p.isHead ? <Badge tone="primary">부서장</Badge> : null}
                            {p.isActive ? null : <Badge>사용 안 함</Badge>}
                            {p.handoverDrafted ? <Badge tone="warning">인계 작성 중</Badge> : null}
                          </div>
                          <div className="text-sm">
                            {p.holder ? (
                              <span className="text-ink">
                                {p.holder.name}
                                {p.holder.jobTitle ? <span className="text-muted"> {p.holder.jobTitle}</span> : null}
                              </span>
                            ) : p.isActive ? (
                              <Badge tone="danger">공석</Badge>
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-0.5 text-xs text-muted">
                          업무분장 {count.duties} · 매뉴얼 {count.manuals}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
              <section className="border-t border-line pt-3" aria-label={`${d.name} 부서 공통 매뉴얼`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">부서 공통 매뉴얼</h3>
                  {canEditManual && canEditManualAny ? (
                    <ManualEditor owner={{ departmentId: d.id }} label="매뉴얼 추가" ownerName={`${d.name} 공통`} />
                  ) : null}
                </div>
                {manuals.length === 0 ? (
                  <p className="mt-1 text-sm text-muted">등록된 공통 매뉴얼이 없습니다.</p>
                ) : (
                  <ul className="mt-1 flex flex-col gap-1">
                    {manuals.map((m) => (
                      <li key={m.id} className="text-sm">
                        <Link href={`/duties/manuals/${m.id}`} className="break-words text-primary underline underline-offset-2">{m.title}</Link>
                        <span className="ml-1.5 text-xs text-muted">{m.versionNo}판</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}

async function PeopleDuties({ employeeId }: { employeeId: number | null }) {
  const people = await listEmployeeDuties(employeeId === null ? {} : { employeeId });
  if (people.length === 0) {
    return (
      <EmptyState
        title={employeeId === null ? "재직 중인 직원이 없습니다" : "직원을 찾을 수 없습니다"}
        description={employeeId === null ? undefined : "퇴사했거나 없는 직원입니다."}
        action={employeeId === null ? undefined : <Link href="/duties?tab=people" className="text-sm text-primary underline underline-offset-2">전체 직원 보기</Link>}
      />
    );
  }
  return (
    <>
      {employeeId === null ? null : (
        <p className="mb-3 text-sm">
          <Link href="/duties?tab=people" className="text-primary underline underline-offset-2">전체 직원 보기</Link>
        </p>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="people-duties">
        {people.map((e) => (
          <Card key={e.employeeId} data-testid={`employee-duties-${e.employeeNo}`}>
            <CardHeader title={e.name} description={[e.departmentName, e.jobTitle, e.employeeNo].filter(Boolean).join(" · ")} />
            <CardBody>
              {e.positions.length === 0 ? (
                <p className="text-sm text-muted">맡고 있는 직무가 없습니다.</p>
              ) : (
                <ul className="flex flex-col gap-4">
                  {e.positions.map((p) => (
                    <li key={`${p.positionId}-${p.assignmentRole}`}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link href={`/duties/${p.positionId}`} className="text-sm font-medium break-words text-ink hover:underline">{p.positionName}</Link>
                        {p.isHead ? <Badge tone="primary">부서장</Badge> : null}
                        {p.assignmentRole === "backup" ? <Badge>부담당</Badge> : null}
                        <span className="text-xs text-muted">{p.departmentName} · {p.startedOn}부터</span>
                      </div>
                      {p.duties.length === 0 ? (
                        <p className="mt-1 text-sm text-muted">업무분장 항목이 없습니다.</p>
                      ) : (
                        <ul className="mt-1 list-disc pl-5 text-sm text-ink">
                          {p.duties.map((duty) => (
                            <li key={duty.id} className="break-words">{duty.title}</li>
                          ))}
                        </ul>
                      )}
                      {p.manuals.length > 0 ? (
                        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm">
                          <span className="text-muted">매뉴얼</span>
                          {p.manuals.map((m) => (
                            <Link key={m.id} href={`/duties/manuals/${m.id}`} className="break-words text-primary underline underline-offset-2">{m.title}</Link>
                          ))}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        ))}
      </div>
    </>
  );
}
