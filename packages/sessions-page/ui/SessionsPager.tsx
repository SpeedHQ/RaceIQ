import { PAGE_SIZE } from "./helpers";
import { useSessionsPageHost } from "./host";

export function SessionsPager({ itemCount, totalPages, visiblePage, setPage }: { itemCount: number; totalPages: number; visiblePage: number; setPage: (page: number) => void }) {
  const { m, Button } = useSessionsPageHost();
  if (totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-between text-xs text-app-text/90">
      <span>
        {m.sessions_showing_prefix()} {visiblePage * PAGE_SIZE + 1}–{Math.min((visiblePage + 1) * PAGE_SIZE, itemCount)} {m.sessions_showing_of()} {itemCount}
      </span>
      <div className="flex gap-1">
        <Button
          variant="app-outline"
          size="app-sm"
          onClick={() => setPage(Math.max(0, visiblePage - 1))}
          disabled={visiblePage === 0}
          className="!py-1 disabled:opacity-30 disabled:cursor-not-allowed"
        >
          {m.sessions_prev()}
        </Button>
        <Button
          variant="app-outline"
          size="app-sm"
          onClick={() => setPage(Math.min(totalPages - 1, visiblePage + 1))}
          disabled={visiblePage >= totalPages - 1}
          className="!py-1 disabled:opacity-30 disabled:cursor-not-allowed"
        >
          {m.common_next()}
        </Button>
      </div>
    </div>
  );
}
