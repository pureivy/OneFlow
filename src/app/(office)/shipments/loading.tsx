/** /shipments 을 불러오는 동안 보이는 자리 */
export default function ShipmentsLoading() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4" data-testid="shipments-loading">
      <p className="text-sm text-muted">불러오는 중…</p>
      <div className="h-24 animate-pulse rounded-lg border border-line bg-subtle" />
      <div className="h-64 animate-pulse rounded-lg border border-line bg-subtle" />
    </div>
  );
}
