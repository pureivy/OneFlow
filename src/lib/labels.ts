import bwipjs from "bwip-js/node";
import { isLotLabelShape, lotLabelValue, parseScan, type ScanResult } from "@/modules/inventory/scan";

/**
 * 라벨 바코드(Code 128) 생성. 서버 전용이다(bwip-js 의 Node 빌드를 쓴다).
 * 클라이언트 컴포넌트는 이 파일이 아니라 `@/modules/inventory/scan`(순수 규칙)을 가져다 쓴다.
 *
 * - 값은 숫자만 받는다(스캐너가 한/영 상태와 무관하게 입력하도록 — docs/devices.md).
 * - LOT 라벨 값은 `lotLabelValue(lot.id)`(숫자 10자리), 스캔 해석은 `parseScan`.
 */
export { isLotLabelShape, lotLabelValue, parseScan, type ScanResult };

export type BarcodeOptions = {
  /** 막대 높이(mm). 기본 12 */
  heightMm?: number;
  /** 배율. 기본 2 */
  scale?: number;
  /** 막대 아래에 숫자를 함께 찍는다. 기본 true */
  withText?: boolean;
};

function renderOptions(value: string, options: BarcodeOptions) {
  if (!/^[0-9]{1,30}$/.test(value)) throw new Error(`라벨 바코드 값은 숫자만(30자리 이하) 쓸 수 있습니다: "${value}"`);
  return {
    bcid: "code128",
    text: value,
    scale: options.scale ?? 2,
    height: options.heightMm ?? 12,
    includetext: options.withText ?? true,
    textxalign: "center" as const,
  };
}

/** Code 128 바코드 SVG 문자열 */
export function barcodeSvg(value: string, options: BarcodeOptions = {}): string {
  return bwipjs.toSVG(renderOptions(value, options));
}

/** Code 128 바코드 PNG */
export function barcodePng(value: string, options: BarcodeOptions = {}): Promise<Buffer> {
  return bwipjs.toBuffer(renderOptions(value, options));
}
