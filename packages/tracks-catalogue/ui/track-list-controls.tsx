import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useTracksCatalogueHost } from "./host";

export type TrackSortKey = "name" | "laps";

interface TrackListControls {
  search: string;
  setSearch: (search: string) => void;
  sortKey: TrackSortKey;
  setSortKey: (sortKey: TrackSortKey) => void;
}

const TrackListControlsContext = createContext<TrackListControls | null>(null);

/** Holds the Tracks page's search and sort so they survive switching between the Circuits, Time Attack and Sprints tabs. */
export function TrackListControlsProvider({ children }: { children: ReactNode }) {
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<TrackSortKey>("name");
  const value = useMemo(() => ({ search, setSearch, sortKey, setSortKey }), [search, sortKey]);
  return <TrackListControlsContext.Provider value={value}>{children}</TrackListControlsContext.Provider>;
}

export function useTrackListControls(): TrackListControls {
  const controls = useContext(TrackListControlsContext);
  if (!controls) throw new Error("useTrackListControls must be used inside TrackListControlsProvider");
  return controls;
}

/** Search box and sort toggle shared by every Tracks tab; `summary` is an optional tab-specific count line. */
export function TrackListToolbar({ summary }: { summary?: ReactNode }) {
  const { m, AppInput, Tabs, TabsList, TabsTrigger } = useTracksCatalogueHost();
  const { search, setSearch, sortKey, setSortKey } = useTrackListControls();
  return (
    <div className="flex items-center flex-wrap gap-3 mb-3">
      <AppInput
        type="search"
        placeholder={m.trackviewer_search_placeholder()}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="min-w-[180px] flex-1 @3xl/workspace:max-w-xs @3xl/workspace:flex-none"
      />
      <div className="flex items-center gap-1.5 text-sm text-app-text-muted @3xl/workspace:gap-1 @3xl/workspace:text-app-label">
        <span className="uppercase tracking-wider">{m.trackviewer_sort_label()}</span>
        <Tabs value={sortKey} onValueChange={(value) => setSortKey(value as TrackSortKey)}>
          <TabsList>
            {(["name", "laps"] as TrackSortKey[]).map((key) => (
              <TabsTrigger key={key} value={key}>
                {key === "name" ? "Name" : m.label_laps()}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      {summary && <div className="text-app-label text-app-text-muted uppercase tracking-wider whitespace-nowrap">{summary}</div>}
    </div>
  );
}
