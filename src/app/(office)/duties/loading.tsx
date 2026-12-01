/** /duties 아래 화면을 불러오는 동안 보이는 자리 */
export default function DutiesLoading() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4" data-testid="duties-loading">
      <p className="text-sm text-muted">불러오는 중…</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="h-40 animate-pulse rounded-lg border border-line bg-subtle" />
        <div className="h-40 animate-pulse rounded-lg border border-line bg-subtle" />
      </div>
    </div>
  );
}
