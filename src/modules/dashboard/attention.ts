import "server-only";
import { can } from "@/lib/authz";
import { listCertificationsNeedingAttention } from "@/modules/company/queries";
import { unpricedReceiptAttention } from "@/modules/finance/dashboard";
import { attendanceAttention } from "@/modules/hr/dashboard";
import { scrapDue, stockShortage } from "@/modules/inventory/attention";
import { listPendingAcknowledgements } from "@/modules/org/position-queries";
import { orderAttention } from "@/modules/orders/dashboard";
import { productionAttention, qcAttention } from "@/modules/production/dashboard";
import { shippingAttention } from "@/modules/shipping/dashboard";
import { loadTaskProgress, loadVacantPositions } from "./loaders";
import type { AttentionSource } from "./types";

/**
 * 현황판 "주의 필요"의 출처 목록. 조건형 알림은 저장하지 않고 여기서 조회 때 계산한다(정본 결정).
 * 마일스톤이 출처를 더할 때는 아래 배열에 함수 하나를 추가한다(납기 지연·미출고 M5, 재고 부족·폐기 예정 M8 …).
 * 각 출처는 보는 사람의 범위(ctx.scope)와 권한을 스스로 지킨다.
 */
const overdueTasks: AttentionSource = async (ctx) => {
  const { totals } = await loadTaskProgress(ctx);
  if (totals.overdue === 0) return [];
  const href = ctx.scope.kind === "employee" ? "/tasks?status=overdue" : "/tasks?tab=all&status=overdue";
  return [{ key: "task-overdue", tone: "danger", label: "기한이 지난 업무", count: totals.overdue, href }];
};

const vacantPositions: AttentionSource = async (ctx) => {
  const vacant = await loadVacantPositions(ctx);
  if (vacant.length === 0) return [];
  return [{ key: "position-vacant", tone: "warning", label: "담당자 없는 직무", count: vacant.length, href: "/duties" }];
};

const pendingHandovers: AttentionSource = async (ctx) => {
  if (ctx.user.employeeId === null) return [];
  const pending = await listPendingAcknowledgements(ctx.user.employeeId);
  if (pending.length === 0) return [];
  return [{ key: "handover-ack", tone: "warning", label: "인수 확인이 필요한 직무", count: pending.length, href: "/duties" }];
};

/** 인증 만료·임박(M1 의 조회 함수). 회사정보를 고치는 사람(대표, 관리 부서장)에게만 보인다. */
const certifications: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "company.edit")) return [];
  const rows = await listCertificationsNeedingAttention(ctx.asOf);
  if (rows.length === 0) return [];
  const expired = rows.some((r) => r.expiry.status === "expired");
  return [
    { key: "cert-expiring", tone: expired ? "danger" : "warning", label: expired ? "만료됐거나 곧 만료되는 인증" : "곧 만료되는 인증", count: rows.length, href: "/company?tab=certifications" },
  ];
};

export const ATTENTION_SOURCES: AttentionSource[] = [overdueTasks, vacantPositions, pendingHandovers, certifications, orderAttention, shippingAttention, productionAttention, qcAttention, stockShortage, scrapDue, unpricedReceiptAttention, attendanceAttention];

export async function loadAttention(ctx: Parameters<AttentionSource>[0]) {
  return (await Promise.all(ATTENTION_SOURCES.map((source) => source(ctx)))).flat();
}
