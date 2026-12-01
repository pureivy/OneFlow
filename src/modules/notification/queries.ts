import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { notification } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";

export type NotificationRow = {
  id: number;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: Date | null;
  createdAt: Date;
};

/** 셸의 알림 종: 읽지 않은 건수 + 최근 목록(읽지 않은 것 먼저, 최신순). 항상 자기 것만 읽는다. */
export async function getNotificationSummary(userId: number, limit = 10, db: DbOrTx = getDb()): Promise<{ unread: number; items: NotificationRow[] }> {
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notification)
    .where(and(eq(notification.recipientUserId, userId), isNull(notification.readAt)));
  const items = await db
    .select({
      id: notification.id,
      kind: notification.kind,
      title: notification.title,
      body: notification.body,
      link: notification.link,
      readAt: notification.readAt,
      createdAt: notification.createdAt,
    })
    .from(notification)
    .where(eq(notification.recipientUserId, userId))
    .orderBy(sql`${notification.readAt} is not null`, desc(notification.createdAt), desc(notification.id))
    .limit(limit);
  return { unread: count?.n ?? 0, items };
}
