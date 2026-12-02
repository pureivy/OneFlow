import { buttonClass } from "@/components/ui/button";
import { EXPORT_LABELS, exportHref, type ExportDataset, type ExportParams } from "../export";

/**
 * "내려받기" 버튼(CSV). 파일 응답이라 next/link 가 아니라 보통 링크로 둔다.
 * 권한이 있는 사람에게만 그린다(부르는 쪽이 `canExport(user, dataset)` 로 확인). 서버도 다시 검사한다.
 */
export function DownloadLink({ dataset, params, label }: { dataset: ExportDataset; params?: ExportParams; label?: string }) {
  return (
    <a href={exportHref(dataset, params)} className={buttonClass("secondary", "sm")} data-testid={`export-${dataset}`} download>
      {label ?? `${EXPORT_LABELS[dataset]} 내려받기(CSV)`}
    </a>
  );
}
