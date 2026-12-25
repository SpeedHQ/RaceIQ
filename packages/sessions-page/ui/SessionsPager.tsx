import { PAGE_SIZE } from "./helpers";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

export function SessionsPager({ itemCount, totalPages, visiblePage, setPage }: { itemCount: number; totalPages: number; visiblePage: number; setPage: (page: number) => void }) {
  if (totalPages <= 1) return null;
  return (
    <div className="ses-pager">
      <span>
        {m.sessions_showing_prefix()} {visiblePage * PAGE_SIZE + 1}–{Math.min((visiblePage + 1) * PAGE_SIZE, itemCount)} {m.sessions_showing_of()} {itemCount}
      </span>
      <div>
        <Button
          onClick={() => setPage(Math.max(0, visiblePage - 1))}
          disabled={visiblePage === 0}
          className="ses-btn"
        >
          {m.sessions_prev()}
        </Button>
        <Button
          onClick={() => setPage(Math.min(totalPages - 1, visiblePage + 1))}
          disabled={visiblePage >= totalPages - 1}
          className="ses-btn"
        >
          {m.common_next()}
        </Button>
      </div>
    </div>
  );
}
