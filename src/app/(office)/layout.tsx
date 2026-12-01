import { OfficeShell } from "@/components/shell/office-shell";
import { requireOfficeUser } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/authz";
import { formatDateTime } from "@/lib/clock";
import { OFFICE_NAV, visibleNav } from "@/lib/nav";
import { getCompanyName } from "@/lib/settings";
import { logoutAction } from "@/modules/auth/actions";
import { NotificationBell } from "@/modules/notification/components/notification-bell";
import { getNotificationSummary } from "@/modules/notification/queries";
import { runDailyJobs } from "@/modules/work/daily-jobs";

export default async function OfficeLayout({ children }: { children: React.ReactNode }) {
  const user = await requireOfficeUser();
  // 정기업무: 스케줄러 없이 사무 화면에 들어올 때 오늘분까지 만든다(하루 1회만 실제로 일한다. modules/work/daily-jobs.ts).
  await runDailyJobs();
  const [companyName, notifications] = await Promise.all([getCompanyName(), getNotificationSummary(user.id)]);
  return (
    <OfficeShell
      companyName={companyName}
      user={{ name: user.name, roleLabel: ROLE_LABELS[user.role], departmentName: user.departmentName }}
      nav={visibleNav(OFFICE_NAV, user)}
      logoutAction={logoutAction}
      bell={
        <NotificationBell
          unread={notifications.unread}
          items={notifications.items.map((n) => ({
            id: n.id,
            title: n.title,
            body: n.body,
            link: n.link,
            read: n.readAt !== null,
            when: formatDateTime(n.createdAt),
          }))}
        />
      }
    >
      {children}
    </OfficeShell>
  );
}
