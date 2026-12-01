import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { LinkTabs, pickTab } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import { can, canForDepartment } from "@/lib/authz";
import { formatDateTime, today } from "@/lib/clock";
import { idParam } from "@/modules/master/filters";
import { HandoverControls } from "@/modules/org/components/handover-controls";
import { PositionEditor } from "@/modules/org/components/position-editor";
import { getPositionDetail, listAssignableEmployees, resolveResponsible } from "@/modules/org/position-queries";
import { DutyList } from "@/modules/work/components/duty-list";
import { ManualEditor } from "@/modules/work/components/manual-editor";
import { RecurringTemplates } from "@/modules/work/components/recurring-templates";
import { listDepartmentManuals, listPositionDuties, listPositionManuals } from "@/modules/work/queries";
import { listRecurringTemplates } from "@/modules/work/task-queries";

export const metadata: Metadata = { title: "직무 상세" };

const VIA_LABELS = { holder: "담당자", head: "부서장", ceo: "대표" } as const;
const TAB_KEYS = ["overview", "recurring"] as const;

export default async function PositionPage({ params, searchParams }: PageProps<"/duties/[id]">) {
  const user = await requireOfficeUser();
  if (!can(user, "duty.view")) return <Forbidden />;

  const positionId = idParam((await params).id);
  const detail = positionId === null ? null : await getPositionDetail(positionId);
  if (!detail) notFound();

  const canEdit = canForDepartment(user, "duty.edit", detail.departmentId);
  const canEditManual = canForDepartment(user, "manual.edit", detail.departmentId);
  // 부서장 직무의 담당자를 바꾸면 역할(권한)이 함께 바뀌므로 계정 관리 권한까지 있어야 한다.
  const canChangeHolder = canEdit && (!detail.isHead || can(user, "user.manage"));
  const [duties, manuals, employees, todayStr] = await Promise.all([
    listPositionDuties(detail.id, { includeInactive: canEdit }),
    listPositionManuals(detail.id, { includeInactive: canEditManual }),
    canChangeHolder || user.employeeId !== null ? listAssignableEmployees() : Promise.resolve([]),
    today(),
  ]);
  const current = detail.current;
  const isHolder = current !== null && user.employeeId !== null && current.employeeId === user.employeeId;
  const needsAcknowledge = isHolder && detail.received !== null && current.handoverConfirmedAt === null;
  const responsible = current === null && detail.isActive ? await resolveResponsible(detail.id, todayStr) : null;

  // 정기업무 탭(M3). 템플릿 관리는 대표·부서장(task.assign)이고 부서장은 자기 부서의 직무만.
  const tab = pickTab((await searchParams).tab, TAB_KEYS, "overview");
  const canEditRecurring = canForDepartment(user, "task.assign", detail.departmentId);
  const templates = await listRecurringTemplates(detail.id, { includeInactive: canEditRecurring });
  const departmentManuals = tab === "recurring" && canEditRecurring ? ((await listDepartmentManuals()).get(detail.departmentId) ?? []) : [];

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/duties" className="text-primary underline underline-offset-2">← 조직·직무</Link>
      </p>
      <PageHeader
        title={detail.name}
        description={`${detail.departmentName} · ${detail.code}`}
        actions={
          <>
            {detail.isHead ? <Badge tone="primary">부서장 직무</Badge> : null}
            {detail.isActive ? null : <Badge>사용 안 함</Badge>}
            {canEdit ? (
              <PositionEditor
                departmentId={detail.departmentId}
                departmentName={detail.departmentName}
                label="직무 수정"
                position={{
                  id: detail.id,
                  code: detail.code,
                  name: detail.name,
                  summary: detail.summary,
                  isHead: detail.isHead,
                  isActive: detail.isActive,
                  sortOrder: detail.sortOrder,
                  hasHolder: current !== null,
                }}
              />
            ) : null}
          </>
        }
      />
      {detail.summary ? <p className="mb-4 text-sm break-words whitespace-pre-wrap text-ink">{detail.summary}</p> : null}

      <LinkTabs
        tabs={[
          { key: "overview", label: "개요" },
          { key: "recurring", label: "정기업무", count: templates.filter((t) => t.isActive).length },
        ]}
        current={tab}
        basePath={`/duties/${detail.id}`}
      />

      {tab === "recurring" ? (
        <Card data-testid="recurring-card">
          <CardHeader
            title="정기업무"
            description="매일·매주·매월 되풀이되는 일. 해당하는 날 이 직무 담당자의 오늘 업무에 자동으로 생깁니다."
          />
          <CardBody>
            <RecurringTemplates
              positionId={detail.id}
              templates={templates}
              manuals={[...manuals, ...departmentManuals].filter((m) => m.isActive).map((m) => ({ id: m.id, title: m.title }))}
              canEdit={canEditRecurring && detail.isActive}
              today={todayStr}
            />
          </CardBody>
        </Card>
      ) : (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card data-testid="holder-card">
          <CardHeader title="담당자" />
          <CardBody className="flex flex-col gap-3">
            {current ? (
              <div>
                <p className="text-base font-semibold text-ink" data-testid="holder-name">{current.employeeName}</p>
                <p className="text-sm text-muted">{current.startedOn}부터</p>
              </div>
            ) : (
              <div data-testid="holder-vacant">
                <Badge tone="danger">공석</Badge>
                {detail.isActive ? (
                  <p className="mt-1.5 text-sm text-muted">
                    {responsible
                      ? `공석인 동안 이 직무의 일은 ${VIA_LABELS[responsible.via]} ${responsible.name}에게 넘어갑니다.`
                      : "공석인 동안 이 직무의 일을 넘겨받을 부서장·대표가 없습니다."}
                  </p>
                ) : null}
              </div>
            )}

            {current && detail.received ? (
              <div className="rounded-md bg-subtle px-3 py-2 text-sm" data-testid="received-handover">
                <p className="font-medium text-ink">
                  {detail.received.fromName}에게서 인계받음
                  {current.handoverConfirmedAt ? (
                    <span className="ml-2 font-normal text-muted">인수 확인 {formatDateTime(current.handoverConfirmedAt)}</span>
                  ) : (
                    <Badge tone="warning" className="ml-2">인수 확인 전</Badge>
                  )}
                </p>
                {detail.received.note ? (
                  <p className="mt-1 break-words whitespace-pre-wrap text-ink">{detail.received.note}</p>
                ) : (
                  <p className="mt-1 text-muted">인계 메모가 없습니다.</p>
                )}
              </div>
            ) : null}

            {current && current.handoverDraftedAt !== null ? (
              <div className="rounded-md bg-warning-soft px-3 py-2 text-sm" data-testid="handover-draft">
                <p className="font-medium text-ink">
                  인계 작성 중 · 후임 {current.handoverToName ?? "미정"}
                </p>
                {current.handoverNote ? (
                  <p className="mt-1 break-words whitespace-pre-wrap text-ink">{current.handoverNote}</p>
                ) : (
                  <p className="mt-1 text-muted">인계 메모는 아직 없습니다.</p>
                )}
                <p className="mt-1 text-muted">부서장이 확정하면 그날 바로 담당자가 바뀝니다.</p>
              </div>
            ) : null}

            {canEdit && !canChangeHolder ? (
              <p className="text-sm text-muted" data-testid="head-needs-user-manage">
                부서장 직무의 담당자는 대표 또는 시스템 관리자가 바꿀 수 있습니다(역할이 함께 바뀝니다).
              </p>
            ) : null}

            <HandoverControls
              position={{ id: detail.id, name: detail.name, isHead: detail.isHead, departmentId: detail.departmentId, isActive: detail.isActive }}
              current={
                current
                  ? {
                      assignmentId: current.id,
                      employeeId: current.employeeId,
                      name: current.employeeName,
                      version: current.version,
                      hasDraft: current.handoverDraftedAt !== null,
                      draftNote: current.handoverNote,
                      draftToEmployeeId: current.handoverToEmployeeId,
                    }
                  : null
              }
              employees={employees}
              canEdit={canChangeHolder}
              isHolder={isHolder}
              needsAcknowledge={needsAcknowledge}
              today={todayStr}
            />
          </CardBody>
        </Card>

        <Card data-testid="duty-card">
          <CardHeader title="업무분장" description="이 직무가 맡는 일. 담당자가 바뀌어도 그대로 남습니다." />
          <CardBody>
            <DutyList positionId={detail.id} duties={duties} canEdit={canEdit} />
          </CardBody>
        </Card>

        <Card data-testid="manual-card">
          <CardHeader
            title="매뉴얼"
            action={canEditManual ? <ManualEditor owner={{ positionId: detail.id }} label="매뉴얼 작성" ownerName={detail.name} /> : undefined}
          />
          <CardBody>
            {manuals.length === 0 ? (
              <p className="text-sm text-muted">등록된 매뉴얼이 없습니다.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {manuals.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                    <span className="min-w-0 text-sm">
                      <Link href={`/duties/manuals/${m.id}`} className="font-medium break-words text-primary underline underline-offset-2">{m.title}</Link>
                      {m.category ? <span className="ml-2 text-muted">{m.category}</span> : null}
                      {m.isActive ? null : <Badge className="ml-2">보관</Badge>}
                    </span>
                    <span className="text-xs text-muted">{m.versionNo}판</span>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        <Card data-testid="history-card">
          <CardHeader title="담당 이력" description="현재와 과거 담당자" />
          <CardBody>
            {detail.history.length === 0 ? (
              <p className="text-sm text-muted">담당 이력이 없습니다.</p>
            ) : (
              <Table>
                <THead>
                  <tr><TH>담당자</TH><TH>기간</TH><TH>종료 사유</TH><TH>인계 메모</TH></tr>
                </THead>
                <TBody>
                  {detail.history.map((h) => (
                    <TR key={h.id}>
                      <TD>
                        {h.employeeName}
                        {h.assignmentRole === "backup" ? <Badge className="ml-2">부담당</Badge> : null}
                        {h.endedOn === null && h.assignmentRole === "primary" ? <Badge tone="success" className="ml-2">현재</Badge> : null}
                        {h.employeeStatus === "resigned" ? <Badge className="ml-2">퇴사</Badge> : null}
                      </TD>
                      <TD className="tabular-nums">{h.startedOn} ~ {h.endedOn ?? ""}</TD>
                      <TD>{h.endReason ?? ""}</TD>
                      <TD className="min-w-48 whitespace-normal">
                        {h.endedOn !== null && h.handoverNote ? <span className="break-words whitespace-pre-wrap">{h.handoverNote}</span> : ""}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardBody>
        </Card>
      </div>
      )}
    </>
  );
}
