/** /floor/receive 를 불러오는 동안 보이는 자리 */
export default function FloorReceiveLoading() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4" data-testid="floor-receive-loading">
      <p className="text-xl text-muted">불러오는 중…</p>
      <div className="h-24 animate-pulse rounded-xl border border-line bg-subtle" />
      <div className="h-64 animate-pulse rounded-xl border border-line bg-subtle" />
    </div>
  );
}
