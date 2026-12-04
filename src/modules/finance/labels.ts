import type { PaymentDirection, PurchaseOrderStatus, SalesInvoiceKind } from "@/db/schema";
import type { BadgeTone } from "@/components/ui/badge";

/** 재무 화면 용어와 상수(클라이언트 컴포넌트도 쓴다. 서버 전용 import 금지). */
export const MAX_PURCHASE_ORDER_LINES = 50;

export const PURCHASE_ORDER_STATUS_LABELS: Record<PurchaseOrderStatus, string> = { open: "진행 중", closed: "종결", cancelled: "취소" };
export const PURCHASE_ORDER_STATUS_TONES: Record<PurchaseOrderStatus, BadgeTone> = { open: "primary", closed: "neutral", cancelled: "neutral" };

export const PAYMENT_DIRECTION_LABELS: Record<PaymentDirection, string> = { in: "입금", out: "지급" };
export const SALES_INVOICE_KIND_LABELS: Record<SalesInvoiceKind, string> = { sale: "매출", return: "반품", cancel: "매출 취소" };

export const LEDGER_KIND_LABELS = { sale: "매출", return: "반품 매출", cancel: "매출 취소", receipt_in: "입금", purchase: "매입", payment_out: "지급" } as const;
