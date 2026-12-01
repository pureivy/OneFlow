import { requireFloorWorkerPage } from "@/lib/auth";

/**
 * 작업자가 확인되지 않았으면 이 구간에 들어오기 전에 작업자 선택 화면(/floor)으로 보낸다.
 * 페이지는 loading.tsx 의 Suspense 안에서 그려져 redirect 가 응답 시작 뒤에 일어나므로 레이아웃에서 먼저 확인한다.
 */
export default async function FloorProductionLayout({ children }: { children: React.ReactNode }) {
  await requireFloorWorkerPage();
  return children;
}
