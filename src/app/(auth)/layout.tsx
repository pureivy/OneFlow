export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <span className="grid size-10 place-items-center rounded-lg bg-primary text-sm font-bold text-white">OF</span>
          <div>
            <p className="text-lg font-semibold tracking-tight text-ink">OneFlow</p>
            <p className="text-sm text-muted">(주)알앤알코리아 통합관리</p>
          </div>
        </div>
        <div className="rounded-xl border border-line bg-surface p-6">{children}</div>
      </div>
    </div>
  );
}
