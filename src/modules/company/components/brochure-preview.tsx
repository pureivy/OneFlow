import { buttonClass } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { BrochureOptions } from "./brochure-options";

export const BROCHURE_PDF_PATH = "/api/company/profile.pdf";

/**
 * 회사소개서 미리보기. 저장본이 없고, 열 때마다 지금의 회사정보로 새로 만든다.
 * PC(넓은 화면)에서는 PDF 를 화면 안에 띄우고, 폰에서는 새 탭으로 연다(폰 브라우저는 PDF 를 화면 안에 띄우지 못한다).
 */
export function BrochurePreview({ canViewAmount, canEdit, includeOrg }: { canViewAmount: boolean; canEdit: boolean; includeOrg: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardBody className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 text-sm text-muted">
            <p>회사정보 탭들에서 &quot;회사소개서에 노출&quot;한 내용으로 열 때마다 새로 만듭니다. 내용이 없는 구역은 빠집니다.</p>
            <p className="mt-1" data-testid="brochure-org-state">
              {includeOrg ? "조직 및 부서별 담당자(부서·직무·이름·직위)는 조직도의 현재 배정에서 가져옵니다. 공석은 빠집니다." : "조직 및 부서별 담당자 구역은 빼도록 설정돼 있습니다."}
            </p>
            <p className="mt-1">{canViewAmount ? "수출 실적의 금액이 함께 나옵니다." : "수출 실적의 금액은 금액 조회 권한이 있는 사람의 소개서에만 나옵니다."}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href={BROCHURE_PDF_PATH} target="_blank" rel="noreferrer" className={buttonClass("secondary")} data-testid="brochure-open">
              새 탭에서 열기
            </a>
            <a href={`${BROCHURE_PDF_PATH}?download=1`} className={buttonClass("primary")} data-testid="brochure-download">
              PDF 내려받기
            </a>
          </div>
        </CardBody>
        {canEdit ? (
          <CardBody className="border-t border-line">
            <BrochureOptions includeOrg={includeOrg} />
          </CardBody>
        ) : null}
      </Card>
      <iframe
        key={String(includeOrg)}
        src={BROCHURE_PDF_PATH}
        title="회사소개서 미리보기"
        data-testid="brochure-frame"
        className="hidden h-[80dvh] w-full rounded-lg border border-line bg-subtle md:block"
      />
      <p className="text-sm text-muted md:hidden">폰에서는 &quot;새 탭에서 열기&quot;로 확인해 주세요.</p>
    </div>
  );
}
