"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ROLE_LABELS } from "@/lib/authz";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { CheckField, MasterToolbar, PanelSection, RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { EMPLOYEE_STATUS_LABELS } from "@/modules/master/labels";
import {
  issueAccountAction,
  reinstateEmployeeAction,
  resetPasswordAction,
  resignEmployeeAction,
  saveEmployeeAction,
  setEmployeePinAction,
  updateAccountAction,
  type IssuedPassword,
} from "../actions";
import type { DepartmentOption, EmployeeRow } from "../queries";

const ACCOUNT_ROLE_OPTIONS = ["staff", "manager", "ceo"] as const;

function StatusBadge({ status }: { status: EmployeeRow["status"] }) {
  return (
    <Badge tone={status === "active" ? "success" : status === "on_leave" ? "warning" : "neutral"}>
      {EMPLOYEE_STATUS_LABELS[status]}
    </Badge>
  );
}

function AccountBadge({ row }: { row: EmployeeRow }) {
  if (row.accountId === null || row.accountRole === null) return <span className="text-faint">없음</span>;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Badge tone={row.accountIsActive ? "primary" : "neutral"}>{ROLE_LABELS[row.accountRole]}</Badge>
      {row.accountIsAdmin ? <Badge tone="warning">관리자</Badge> : null}
      {row.accountIsActive ? null : <Badge>비활성</Badge>}
    </span>
  );
}

type Props = {
  rows: EmployeeRow[];
  departments: DepartmentOption[];
  canEdit: boolean;
  /** 계정 발급·역할·비밀번호 재설정 권한(user.manage) */
  canManageUsers: boolean;
  currentUserId: number;
  /** 오늘 날짜 "YYYY-MM-DD"(퇴사일 기본값) */
  today: string;
  filter: React.ReactNode;
};

export function EmployeeMaster({ rows, departments, canEdit, canManageUsers, currentUserId, today, filter }: Props) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <MasterToolbar filter={filter} count={rows.length} createLabel="직원 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="조건에 맞는 직원이 없습니다" />
      ) : (
        <Table>
          <THead>
            <tr><TH>사번</TH><TH>이름</TH><TH>부서</TH><TH>직급</TH><TH>상태</TH><TH>계정</TH></tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD className="tabular-nums">{r.employeeNo}</TD>
                <TD>
                  <RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton>
                  {r.isFieldWorker ? <Badge className="ml-2">현장</Badge> : null}
                </TD>
                <TD>{r.departmentName ?? ""}</TD>
                <TD>{r.jobTitle ?? ""}</TD>
                <TD><StatusBadge status={r.status} /></TD>
                <TD><AccountBadge row={r} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel
        open={open}
        onClose={close}
        wide
        title={selected ? "직원 정보" : "직원 등록"}
        description={selected ? `${selected.employeeNo} · ${selected.name}` : "사번은 로그인 ID로도 씁니다."}
      >
        {open ? (
          <EmployeePanel
            key={panel?.nonce}
            row={selected}
            departments={departments}
            canEdit={canEdit}
            canManageUsers={canManageUsers}
            currentUserId={currentUserId}
            today={today}
            onClose={close}
          />
        ) : null}
      </SidePanel>
    </>
  );
}

function EmployeePanel({
  row,
  departments,
  canEdit,
  canManageUsers,
  currentUserId,
  today,
  onClose,
}: Omit<Props, "rows" | "filter"> & { row: EmployeeRow | null; onClose: () => void }) {
  // 발급·재설정한 임시 비밀번호. 패널을 닫으면 사라진다.
  const [issued, setIssued] = React.useState<IssuedPassword | null>(null);
  const onIssued = React.useCallback((result: { data?: IssuedPassword }) => setIssued(result.data ?? null), []);
  const resigned = row?.status === "resigned";
  const hasAccount = row !== null && row.accountId !== null;

  return (
    <>
      <ActionForm action={saveEmployeeAction} onSuccess={onClose}>
        {(errors) => (
          <fieldset disabled={!canEdit} className="flex flex-col gap-4">
            {row ? <input type="hidden" name="id" value={row.id} /> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="사번"
                htmlFor="emp-no"
                required
                hint={hasAccount ? "계정이 발급돼 있어 바꿀 수 없습니다." : undefined}
                error={errors?.employeeNo}
              >
                <Input
                  id="emp-no"
                  name="employeeNo"
                  defaultValue={row?.employeeNo ?? ""}
                  maxLength={30}
                  autoCapitalize="characters"
                  readOnly={hasAccount}
                />
              </Field>
              <Field label="이름" htmlFor="emp-name" required error={errors?.name}>
                <Input id="emp-name" name="name" defaultValue={row?.name ?? ""} maxLength={50} />
              </Field>
              <Field label="부서" htmlFor="emp-dept" error={errors?.departmentId}>
                <Select id="emp-dept" name="departmentId" defaultValue={row?.departmentId ?? ""}>
                  <option value="">부서 없음</option>
                  {departments
                    .filter((d) => d.isActive || d.id === row?.departmentId)
                    .map((d) => (
                      <option key={d.id} value={d.id}>{d.isActive ? d.name : `${d.name} (사용 안 함)`}</option>
                    ))}
                </Select>
              </Field>
              <Field label="직급" htmlFor="emp-title" error={errors?.jobTitle}>
                <Input id="emp-title" name="jobTitle" defaultValue={row?.jobTitle ?? ""} maxLength={30} />
              </Field>
              {resigned ? (
                <Field label="재직 상태" htmlFor="emp-status-fixed" hint={row?.resignedOn ? `퇴사일 ${row.resignedOn}` : undefined}>
                  <Input id="emp-status-fixed" value={EMPLOYEE_STATUS_LABELS.resigned} readOnly />
                </Field>
              ) : (
                <Field label="재직 상태" htmlFor="emp-status" required error={errors?.status}>
                  <Select id="emp-status" name="status" defaultValue={row?.status ?? "active"}>
                    <option value="active">{EMPLOYEE_STATUS_LABELS.active}</option>
                    <option value="on_leave">{EMPLOYEE_STATUS_LABELS.on_leave}</option>
                  </Select>
                </Field>
              )}
              <Field label="입사일" htmlFor="emp-hired" error={errors?.hiredOn}>
                <Input id="emp-hired" name="hiredOn" type="date" defaultValue={row?.hiredOn ?? ""} />
              </Field>
              <Field label="전화" htmlFor="emp-phone" error={errors?.phone}>
                <Input id="emp-phone" name="phone" type="tel" defaultValue={row?.phone ?? ""} maxLength={30} />
              </Field>
              <Field label="이메일" htmlFor="emp-email" error={errors?.email}>
                <Input id="emp-email" name="email" type="email" defaultValue={row?.email ?? ""} maxLength={100} />
              </Field>
            </div>
            <CheckField
              name="isFieldWorker"
              label="현장 작업자"
              defaultChecked={row?.isFieldWorker ?? false}
              hint="현장 패드의 작업자 목록에 나옵니다. PIN은 저장한 뒤 아래에서 설정합니다."
            />
            <Field label="메모" htmlFor="emp-note" error={errors?.note}>
              <Textarea id="emp-note" name="note" rows={2} maxLength={500} defaultValue={row?.note ?? ""} />
            </Field>
            {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
          </fieldset>
        )}
      </ActionForm>

      {row && !resigned ? (
        <PanelSection title="담당 직무" description="직무에 붙은 업무분장과 매뉴얼은 조직·직무 화면에서 봅니다.">
          {row.positions.length === 0 ? (
            <p className="text-sm text-muted">맡고 있는 직무가 없습니다.</p>
          ) : (
            <ul className="flex flex-col gap-1.5" data-testid="employee-positions">
              {row.positions.map((p) => (
                <li key={`${p.positionId}-${p.assignmentRole}`} className="flex flex-wrap items-center gap-1.5 text-sm">
                  <Link href={`/duties/${p.positionId}`} className="font-medium text-primary underline underline-offset-2">{p.positionName}</Link>
                  {p.isHead ? <Badge tone="primary">부서장</Badge> : null}
                  {p.assignmentRole === "backup" ? <Badge>부담당</Badge> : null}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-sm">
            <Link href={`/duties?tab=people&employee=${row.id}`} className="text-primary underline underline-offset-2">담당업무 보기</Link>
          </p>
        </PanelSection>
      ) : null}

      {row ? (
        <PanelSection title="로그인 계정" description={hasAccount ? `로그인 ID ${row.employeeNo}` : "아직 계정이 없습니다."}>
          {issued ? (
            <div className="mb-4 rounded-md bg-warning-soft px-3 py-3 text-sm text-ink" data-testid="issued-password">
              <p className="font-medium">임시 비밀번호를 직원에게 전달해 주세요.</p>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt className="text-muted">로그인 ID</dt>
                <dd className="tabular-nums">{issued.loginId}</dd>
                <dt className="text-muted">임시 비밀번호</dt>
                <dd className="font-mono font-semibold break-all" data-testid="issued-password-value">{issued.initialPassword}</dd>
              </dl>
              <p className="mt-2 text-muted">이 창을 닫으면 다시 볼 수 없습니다. 첫 로그인 때 새 비밀번호로 바꾸게 됩니다.</p>
            </div>
          ) : null}

          {!hasAccount ? (
            canManageUsers && !resigned ? (
              <ActionForm<IssuedPassword> action={issueAccountAction} onSuccess={onIssued}>
                {(errors) => (
                  <>
                    <input type="hidden" name="employeeId" value={row.id} />
                    <Field label="역할" htmlFor="acct-new-role" required error={errors?.role}>
                      <Select id="acct-new-role" name="role" defaultValue="staff">
                        {ACCOUNT_ROLE_OPTIONS.map((role) => (
                          <option key={role} value={role}>{ROLE_LABELS[role]}</option>
                        ))}
                      </Select>
                    </Field>
                    <CheckField name="isAdmin" label="시스템 관리자" hint="부서와 무관하게 사무 메뉴 전체를 쓸 수 있습니다." />
                    <ActionSubmit className="self-start" pendingText="발급 중…">계정 발급</ActionSubmit>
                  </>
                )}
              </ActionForm>
            ) : (
              <p className="text-sm text-muted">
                {resigned ? "퇴사한 직원에게는 계정을 발급할 수 없습니다." : "계정 발급은 대표 또는 시스템 관리자가 할 수 있습니다."}
              </p>
            )
          ) : canManageUsers && row.accountId !== null && row.accountId !== currentUserId ? (
            <>
              <ActionForm action={updateAccountAction}>
                {(errors) => (
                  <>
                    <input type="hidden" name="userId" value={row.accountId ?? ""} />
                    <Field label="역할" htmlFor="acct-role" required error={errors?.role}>
                      <Select id="acct-role" name="role" defaultValue={row.accountRole === "floor" || row.accountRole === null ? "staff" : row.accountRole}>
                        {ACCOUNT_ROLE_OPTIONS.map((role) => (
                          <option key={role} value={role}>{ROLE_LABELS[role]}</option>
                        ))}
                      </Select>
                    </Field>
                    <CheckField name="isAdmin" label="시스템 관리자" defaultChecked={row.accountIsAdmin ?? false} hint="부서와 무관하게 사무 메뉴 전체를 쓸 수 있습니다." />
                    <CheckField name="isActive" label="계정 사용" defaultChecked={row.accountIsActive ?? false} hint="끄면 바로 로그아웃되고 다시 로그인할 수 없습니다." />
                    <ActionSubmit className="self-start" variant="secondary">계정 저장</ActionSubmit>
                  </>
                )}
              </ActionForm>
              {resigned ? null : (
                <ActionForm<IssuedPassword> action={resetPasswordAction} onSuccess={onIssued} className="mt-4 flex flex-col items-start gap-3">
                  {() => (
                    <>
                      <input type="hidden" name="userId" value={row.accountId ?? ""} />
                      <p className="text-sm text-muted">
                        비밀번호를 임시 값으로 바꾸고 모든 기기에서 로그아웃시킵니다.
                        {row.accountMustChangePassword ? " (아직 첫 비밀번호 변경 전입니다.)" : ""}
                      </p>
                      <ActionSubmit variant="secondary" pendingText="재설정 중…">초기 비밀번호 재설정</ActionSubmit>
                    </>
                  )}
                </ActionForm>
              )}
            </>
          ) : (
            <div className="flex flex-col gap-2 text-sm">
              <AccountBadge row={row} />
              <p className="text-muted">
                {row.accountId === currentUserId
                  ? "본인 계정의 역할과 사용 여부는 바꿀 수 없습니다. 비밀번호는 설정 화면에서 바꿉니다."
                  : "계정 변경은 대표 또는 시스템 관리자가 할 수 있습니다."}
              </p>
            </div>
          )}
        </PanelSection>
      ) : null}

      {row && canEdit && !resigned && row.isFieldWorker ? (
        <PanelSection title="현장 PIN" description={row.hasPin ? "PIN이 설정돼 있습니다. 새로 넣으면 바뀌고 잠금도 풀립니다." : "아직 PIN이 없습니다."}>
          <ActionForm action={setEmployeePinAction}>
            {(errors) => (
              <>
                <input type="hidden" name="employeeId" value={row.id} />
                <Field label="새 PIN(숫자 4자리)" htmlFor="emp-pin" required error={errors?.pin}>
                  <Input id="emp-pin" name="pin" type="password" inputMode="numeric" maxLength={4} autoComplete="off" className="w-32" />
                </Field>
                <ActionSubmit className="self-start" variant="secondary">PIN 설정</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}

      {row && canEdit && !resigned && hasAccount && !canManageUsers ? (
        <PanelSection title="퇴사 처리">
          <p className="text-sm text-muted" data-testid="resign-needs-user-manage">
            로그인 계정이 있는 직원의 퇴사 처리는 대표 또는 시스템 관리자가 할 수 있습니다.
          </p>
        </PanelSection>
      ) : null}

      {row && canEdit && !resigned && (!hasAccount || canManageUsers) && row.accountId !== currentUserId ? (
        <PanelSection
          title="퇴사 처리"
          description="맡고 있는 직무 배정을 끝내고, 계정을 비활성으로 바꾸고, 로그인돼 있는 기기를 모두 로그아웃시킵니다. 잘못 처리했으면 퇴사 직원을 열어 재직으로 되돌릴 수 있지만, 끝난 직무 배정은 다시 지정해야 합니다."
        >
          {row.positions.some((p) => p.assignmentRole === "primary") ? (
            <div className="mb-4 rounded-md bg-warning-soft px-3 py-3 text-sm text-ink" data-testid="resign-open-positions">
              <p className="font-medium">맡고 있는 직무가 있습니다. 먼저 인수인계를 해 주세요.</p>
              <ul className="mt-1.5 flex flex-col gap-1">
                {row.positions
                  .filter((p) => p.assignmentRole === "primary")
                  .map((p) => (
                    <li key={p.positionId}>
                      <Link href={`/duties/${p.positionId}`} className="font-medium text-primary underline underline-offset-2">
                        {p.positionName} — 담당자 변경하러 가기
                      </Link>
                    </li>
                  ))}
              </ul>
              <p className="mt-1.5 text-muted">인수인계 없이 퇴사 처리하면 이 직무는 공석이 되고, 그 일은 부서장(없으면 대표)에게 넘어갑니다.</p>
            </div>
          ) : null}
          <ActionForm action={resignEmployeeAction} onSuccess={onClose}>
            {(errors) => (
              <>
                <input type="hidden" name="employeeId" value={row.id} />
                <Field label="퇴사일" htmlFor="emp-resigned" required error={errors?.resignedOn} hint="오늘 또는 지난 날짜. 퇴사 예정일은 미리 넣을 수 없습니다.">
                  <Input id="emp-resigned" name="resignedOn" type="date" defaultValue={today} max={today} className="w-48" />
                </Field>
                <ActionSubmit className="self-start" variant="danger" pendingText="처리 중…">퇴사 처리</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}

      {row && canEdit && resigned ? (
        <PanelSection
          title="퇴사 되돌리기"
          description="재직 상태로 되돌립니다(잘못 처리한 퇴사, 재입사). 끝난 직무 배정은 되살아나지 않으니 조직·직무 화면에서 다시 지정해 주세요."
        >
          <ActionForm action={reinstateEmployeeAction} onSuccess={onClose} className="flex flex-col items-start gap-3">
            {() => (
              <>
                <input type="hidden" name="employeeId" value={row.id} />
                {hasAccount ? (
                  <p className="text-sm text-muted" data-testid="reinstate-account-note">
                    로그인 계정은 꺼진 채로 남습니다. 되돌린 뒤 {canManageUsers ? "위의 \"계정 사용\"을 켜고 비밀번호를 재설정해 주세요." : "대표 또는 시스템 관리자가 계정을 다시 켜야 로그인할 수 있습니다."}
                  </p>
                ) : null}
                <ActionSubmit variant="secondary" pendingText="처리 중…">재직으로 되돌리기</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}
    </>
  );
}
