/** /floor/production 을 불러오는 동안 보이는 자리 */
export default function FloorProductionLoading() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4" data-testid="floor-production-loading">
      <p className="text-xl text-muted">불러오는 중…</p>
      <div className="h-32 animate-pulse rounded-xl border border-line bg-subtle" />
      <div className="h-32 animate-pulse rounded-xl border border-line bg-subtle" />
    </div>
  );
}
