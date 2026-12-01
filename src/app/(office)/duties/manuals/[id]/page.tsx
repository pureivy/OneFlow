import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { requireOfficeUser } from "@/lib/auth";
import { can, canForDepartment } from "@/lib/authz";
import { formatDateTime } from "@/lib/clock";
import { idParam } from "@/modules/master/filters";
import { ManualEditor } from "@/modules/work/components/manual-editor";
import { getManualDetail } from "@/modules/work/queries";

export const metadata: Metadata = { title: "매뉴얼" };

export default async function ManualPage({ params, searchParams }: PageProps<"/duties/manuals/[id]">) {
  const user = await requireOfficeUser();
  if (!can(user, "duty.view")) return <Forbidden />;

  const manualId = idParam((await params).id);
  const versionNo = idParam((await searchParams).v);
  const detail = manualId === null ? null : await getManualDetail(manualId, versionNo);
  if (!detail) notFound();

  const canEdit = canForDepartment(user, "manual.edit", detail.departmentId);
  const viewingOld = detail.shown.versionNo !== detail.currentVersionNo;
  const backHref = detail.positionId !== null ? `/duties/${detail.positionId}` : "/duties";
  const ownerName = detail.positionName ?? `${detail.departmentName} 공통`;

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href={backHref} className="text-primary underline underline-offset-2">← {detail.positionName ?? "조직·직무"}</Link>
      </p>
      <PageHeader
        title={detail.title}
        description={[detail.departmentName, detail.positionName ?? "부서 공통 매뉴얼", detail.category].filter(Boolean).join(" · ")}
        actions={
          <>
            {detail.isActive ? null : <Badge>보관</Badge>}
            {canEdit && !viewingOld ? (
              <ManualEditor
                label="개정"
                ownerName={ownerName}
                manual={{
                  id: detail.id,
                  title: detail.title,
                  category: detail.category,
                  content: detail.shown.content,
                  isActive: detail.isActive,
                  versionNo: detail.currentVersionNo,
                }}
              />
            ) : null}
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <Card>
          <CardHeader
            title={`${detail.shown.versionNo}판`}
            description={[detail.shown.authorName, formatDateTime(detail.shown.createdAt), detail.shown.changeNote].filter(Boolean).join(" · ")}
          />
          <CardBody>
            {viewingOld ? (
              <p className="mb-3 rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="manual-old-version">
                이전 버전을 보고 있습니다.{" "}
                <Link href={`/duties/manuals/${detail.id}`} className="font-medium text-primary underline underline-offset-2">현재 버전({detail.currentVersionNo}판) 보기</Link>
              </p>
            ) : null}
            <div className="text-sm leading-7 break-words whitespace-pre-wrap text-ink" data-testid="manual-content">{detail.shown.content}</div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="버전" description="개정할 때마다 쌓입니다" />
          <CardBody>
            <ul className="flex flex-col divide-y divide-line" data-testid="manual-versions">
              {detail.versions.map((v) => {
                const isCurrent = v.versionNo === detail.currentVersionNo;
                const isShown = v.versionNo === detail.shown.versionNo;
                return (
                  <li key={v.versionNo} className="py-2 first:pt-0 last:pb-0">
                    <Link
                      href={isCurrent ? `/duties/manuals/${detail.id}` : `/duties/manuals/${detail.id}?v=${v.versionNo}`}
                      aria-current={isShown ? "page" : undefined}
                      className={isShown ? "text-sm font-semibold text-ink" : "text-sm font-medium text-primary underline underline-offset-2"}
                    >
                      {v.versionNo}판
                    </Link>
                    {isCurrent ? <Badge tone="success" className="ml-2">현재</Badge> : null}
                    <p className="text-xs text-muted">{[formatDateTime(v.createdAt), v.authorName].filter(Boolean).join(" · ")}</p>
                    {v.changeNote ? <p className="text-xs break-words text-muted">{v.changeNote}</p> : null}
                  </li>
                );
              })}
            </ul>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
