import type { DeliveryMethod, DeliveryStatus, ReturnDisposition, SalesReturnKind, SalesReturnStatus, ShipmentKind, ShipmentStatus } from "@/db/schema";

/**
 * 출고 화면 용어와 순수 계산(import 는 타입뿐이라 클라이언트 컴포넌트도 쓴다).
 */
type Tone = "neutral" | "primary" | "success" | "warning" | "danger";

export const SHIPMENT_KIND_LABELS: Record<ShipmentKind, string> = { normal: "발주 출고", exchange: "교환 출고", sample: "샘플 출고" };
export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = { planned: "출고계획", picking: "피킹 중", confirmed: "출고 확정", cancelled: "취소" };
export const SHIPMENT_STATUS_TONES: Record<ShipmentStatus, Tone> = { planned: "neutral", picking: "primary", confirmed: "success", cancelled: "danger" };
export const DELIVERY_METHOD_LABELS: Record<DeliveryMethod, string> = { direct: "직접 배송", courier: "택배", freight: "화물", pickup: "방문 수령" };
export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = { preparing: "배송 준비", in_transit: "배송 중", delivered: "배송 완료" };
export const DELIVERY_STATUS_TONES: Record<DeliveryStatus, Tone> = { preparing: "neutral", in_transit: "primary", delivered: "success" };
export const RETURN_KIND_LABELS: Record<SalesReturnKind, string> = { return: "반품", exchange: "교환" };
export const RETURN_STATUS_LABELS: Record<SalesReturnStatus, string> = { requested: "접수", received: "입고 확인", inspected: "검수 완료" };
export const RETURN_STATUS_TONES: Record<SalesReturnStatus, Tone> = { requested: "warning", received: "primary", inspected: "success" };
export const DISPOSITION_LABELS: Record<ReturnDisposition, string> = { restock: "재입고", scrap: "폐기" };

export const MAX_SHIPMENT_LINES = 50;

/** 출고 확정 뒤 이 일수가 지나도록 배송 완료가 아니면 "주의 필요"에 올린다(app_setting `shipping_delivery_alert_days`, 편집 화면 없음). */
export const DELIVERY_ALERT_DAYS_KEY = "shipping_delivery_alert_days";
export const DEFAULT_DELIVERY_ALERT_DAYS = 3;

/**
 * 운송사별 배송 조회 주소(연동 없음. 링크만 만든다). 송장번호는 숫자·영문·하이픈만 받는다.
 * 주소 형식은 각 운송사의 공개 조회 화면이고 실제 기기에서 열어 확인하지는 못했다(docs 의 알려진 한계).
 */
export const CARRIERS: readonly { name: string; url: (trackingNo: string) => string }[] = [
  { name: "CJ대한통운", url: (n) => `https://trace.cjlogistics.com/next/tracking.html?wblNo=${n}` },
  { name: "한진택배", url: (n) => `https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2=${n}` },
  { name: "롯데택배", url: (n) => `https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo=${n}` },
  { name: "우체국택배", url: (n) => `https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=${n}` },
  { name: "로젠택배", url: (n) => `https://www.ilogen.com/web/personal/trace/${n}` },
];

export function trackingUrl(carrier: string | null, trackingNo: string | null): string | null {
  if (!carrier || !trackingNo) return null;
  const clean = trackingNo.replace(/[\s-]/g, "");
  if (!/^[0-9A-Za-z]{6,30}$/.test(clean)) return null;
  const found = CARRIERS.find((c) => c.name === carrier.trim());
  return found ? found.url(encodeURIComponent(clean)) : null;
}

/** 패드 스캔 거부 문구(화면이 전체 화면 차단으로 바꿔 보여 준다) */
export const WRONG_ITEM_MESSAGE = "이 출고에 없는 품목입니다.";
