export function RacingLineSkeleton({ label, testId }: { label: string; testId?: string }) {
  return (
    <div data-testid={testId} className="flex flex-col gap-2 p-2" role="status" aria-label={label}>
      <span className="text-xs text-app-text-muted">{label}</span>
      <div className="h-5 w-full animate-pulse rounded bg-app-surface-alt" />
      <div className="h-5 w-4/5 animate-pulse rounded bg-app-surface-alt" />
      <div className="h-5 w-3/5 animate-pulse rounded bg-app-surface-alt" />
    </div>
  );
}

export function RacingLineError({ message }: { message: string }) {
  return (
    <p data-testid="racing-line-error" role="alert" className="p-2 text-xs text-status-warning">
      {message}
    </p>
  );
}
