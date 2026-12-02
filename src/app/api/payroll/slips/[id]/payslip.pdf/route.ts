import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { contentDisposition } from "@/lib/file-types";
import { getCompanyName } from "@/lib/settings";
import { runPayslipRequest } from "@/modules/hr/payroll-export";
import { attendanceLines } from "@/modules/hr/payroll-labels";
import { renderPayslipPdf } from "@/pdf/Payslip";

/**
 * 급여명세서 PDF(M14). 확정 때 얼린 명세 줄을 요청할 때마다 렌더한다(저장본 없음). 직원별 1건이고 일괄 내려받기는 없다.
 * - 확장자가 있는 경로라 proxy 를 거치지 않는다. 순서: 로그인(401) → 비밀번호 변경 대상·현장 단말(403) → **그 밖은 404**.
 *   본인의 "지금 보이는 차수" 명세이거나 급여 권한자(대표·지정 담당자)가 아니면, 그 id 의 명세가 있어도 없는 것으로 답한다
 *   (다른 핸들러의 "권한 없음 = 403"과 다르다 — 남의 명세 id 가 있는지 알려 주지 않으려는 것이다).
 * - 급여 권한자가 남의 명세를 열면 감사 기록(action "export")이 남는다. 응답은 저장·캐시하지 않게 한다.
 */
export async function GET(_request: Request, { params }: RouteContext<"/api/payroll/slips/[id]/payslip.pdf">): Promise<Response> {
  const user = await getCurrentUser();
  const { id } = await params;
  const result = await runPayslipRequest(getDb(), user, /^\d{1,9}$/.test(id) ? Number(id) : null);
  if (result.status !== 200) return new Response(null, { status: result.status, headers: { "Cache-Control": "no-store" } });
  const d = result.document;
  const pdf = await renderPayslipPdf({
    companyName: await getCompanyName(),
    month: d.month,
    payOn: d.payOn,
    employeeNo: d.employee.employeeNo,
    employeeName: d.employee.name,
    departmentName: d.employee.departmentName,
    jobTitle: d.employee.jobTitle,
    items: d.items,
    gross: d.gross,
    deduction: d.deduction,
    net: d.net,
    attendance: d.attendance ? attendanceLines(d.attendance.summary) : [],
  });
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": contentDisposition("inline", result.asciiName, result.fileName),
      "Content-Length": String(pdf.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
