import Link from "next/link";
import { NavIcon } from "@/components/shell/nav-icon";
import { floorButtonClass } from "@/components/ui/floor-button";
import { getFloorWorker, requireFloorUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { getDb } from "@/lib/db";
import { FLOOR_NAV, visibleNav } from "@/lib/nav";
import { FloorPunch } from "@/modules/hr/components/floor-punch";
import { getPunchState } from "@/modules/hr/queries";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import { listFloorWorkers } from "@/modules/org/floor-auth";
import { FLOOR_IDLE_MINUTES } from "@/modules/org/floor-auth-validators";
import { FloorLockButton } from "./_components/floor-lock-button";
import { FloorWorkerGate } from "./_components/floor-worker-gate";

export default async function FloorHomePage() {
  const user = await requireFloorUser();
  const worker = await getFloorWorker();

  // 작업자가 확인되지 않았으면(처음, 잠금, 10분 무조작) 이름 타일 + PIN 화면만 보여 준다.
  if (!worker) return <FloorWorkerGate workers={await listFloorWorkers(getDb())} />;

  const tiles = visibleNav(FLOOR_NAV, user);
  // 출근·퇴근(M13): 근무 형태가 있는 작업자에게만 보인다. 누구의 기록인지는 서버 세션의 작업자에서 읽는다.
  const punch = can(user, "attendance.punch") ? await getPunchState(worker.employeeId, { today: await today(), now: await now() }) : null;
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4">
        <div className="min-w-0">
          <p className="text-base text-muted">작업자</p>
          <p className="truncate text-2xl font-semibold text-ink" data-testid="floor-worker-name">
            {worker.name}
          </p>
          <p className="text-base text-muted">
            다른 작업자가 쓰려면 잠금을 눌러 주세요. {FLOOR_IDLE_MINUTES}분 동안 조작이 없으면 자동으로 잠깁니다.
          </p>
        </div>
        <FloorLockButton />
      </div>

      {punch?.eligible ? <FloorPunch state={punch} requestId={newPadRequestId()} /> : null}

      <h1 className="mb-4 text-2xl font-semibold text-ink">현장 홈</h1>
      {tiles.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted" data-testid="floor-no-menu">
          이 단말에서 쓸 수 있는 현장 메뉴가 아직 없습니다.
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-4">
          {tiles.map((tile) => (
            <li key={tile.href}>
              <Link href={tile.href} data-floor-button="" className={floorButtonClass("secondary", "h-40 w-full flex-col text-2xl")}>
                <NavIcon name={tile.icon} className="size-12" />
                {tile.label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
