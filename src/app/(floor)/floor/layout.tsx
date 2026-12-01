import type { Metadata } from "next";
import { FloorShell } from "@/components/shell/floor-shell";
import { getFloorWorker, requireFloorUser } from "@/lib/auth";
import { formatKoreanDate, systemNow, today } from "@/lib/clock";
import { logoutAction } from "@/modules/auth/actions";
import { FloorIdleLock } from "./_components/floor-idle-lock";

export const metadata: Metadata = { title: "현장" };

export default async function FloorLayout({ children }: { children: React.ReactNode }) {
  const user = await requireFloorUser();
  const worker = await getFloorWorker();
  const todayStr = await today();
  return (
    <FloorShell terminalName={user.name} dateLabel={formatKoreanDate(todayStr)} logoutAction={logoutAction}>
      {worker ? <FloorIdleLock remainingMs={Math.max(0, worker.expiresAt.getTime() - systemNow().getTime())} /> : null}
      {children}
    </FloorShell>
  );
}
