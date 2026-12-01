/** /tasks 를 불러오는 동안 보이는 자리 */
export default function TasksLoading() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4" data-testid="tasks-loading">
      <p className="text-sm text-muted">불러오는 중…</p>
      <div className="h-10 animate-pulse rounded-md border border-line bg-subtle" />
      <div className="h-48 animate-pulse rounded-lg border border-line bg-subtle" />
    </div>
  );
}
