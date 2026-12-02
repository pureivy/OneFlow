import { and, eq, isNull } from "drizzle-orm";
import { notification } from "@/db/schema";
import type { Tx } from "@/lib/db";

/**
 * 사건형 알림(업무지시, 인계 확정, 이후 발주 변경)의 쓰기. 조건형 알림(지연, 재고 부족 등)은 저장하지 않는다(현황판 "주의 필요"가 조회 때 계산).
 *
 * - 다른 모듈의 service 가 자기 트랜잭션에서 `notify(tx, …)` 를 부른다(lib/audit 의 writeAudit 와 같은 쓰임).
 * - 받는 사람은 계정(app_user)이다. 직무에 보내려면 호출하는 쪽이 `resolveResponsible` 로 그 시점의 책임자를 찾아 계정을 넘긴다.
 * - 알림 자체는 감사 로그를 남기지 않는다(알림을 만든 업무 행이 감사 로그에 있다). 읽음 처리도 남기지 않는다.
 */
export const NOTIFICATION_KINDS = ["task_directive", "handover", "order_change", "leave_request", "leave_decision", "payroll"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export type NotifyInput = {
  recipientUserId: number;
  kind: NotificationKind;
  title: string;
  body?: string | null;
  /** 눌렀을 때 갈 앱 안의 경로("/today" 등) */
  link?: string | null;
  now: Date;
};

export async function notify(tx: Tx, input: NotifyInput): Promise<number> {
  const [row] = await tx
    .insert(notification)
    .values({
      recipientUserId: input.recipientUserId,
      kind: input.kind,
      title: input.title,
      body: input.body ?? null,
      link: input.link ?? null,
      createdAt: input.now,
    })
    .returning({ id: notification.id });
  return row.id;
}

/** 내 알림 1건을 읽음으로. 남의 알림 id 를 넘기면 아무것도 바뀌지 않는다(false). */
export async function markNotificationRead(tx: Tx, args: { userId: number; id: number; now: Date }): Promise<boolean> {
  const rows = await tx
    .update(notification)
    .set({ readAt: args.now })
    .where(and(eq(notification.id, args.id), eq(notification.recipientUserId, args.userId), isNull(notification.readAt)))
    .returning({ id: notification.id });
  return rows.length > 0;
}

/** 내 읽지 않은 알림을 모두 읽음으로. 바뀐 건수를 돌려준다. */
export async function markAllNotificationsRead(tx: Tx, args: { userId: number; now: Date }): Promise<number> {
  const rows = await tx
    .update(notification)
    .set({ readAt: args.now })
    .where(and(eq(notification.recipientUserId, args.userId), isNull(notification.readAt)))
    .returning({ id: notification.id });
  return rows.length;
}
