import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { GripVertical, Search } from "lucide-react";
import { Button, useMessages } from "./host";
import { DOCK_CATEGORIES, dockCategoryHints, dockCategoryLabels, type DockCategory } from "./dock-widgets/catalog";

const PREVIEW_WIDTH = 384;
const PREVIEW_HEIGHT = 280;

export interface DockCatalogEntry { id: string; label: string; category: DockCategory; preview: ReactNode }
type Filter = DockCategory | "all";

function useOnScreenScale<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  const [scale, setScale] = useState(0.5);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const intersection = new IntersectionObserver(([entry]) => setVisible(entry!.isIntersecting));
    const resize = new ResizeObserver(() => setScale(node.clientWidth / PREVIEW_WIDTH));
    intersection.observe(node);
    resize.observe(node);
    return () => { intersection.disconnect(); resize.disconnect(); };
  }, []);
  return [ref, visible, scale] as const;
}

function DockCatalogCard({ entry, onAdd, onCardPointerDown }: {
  entry: DockCatalogEntry;
  onAdd: (id: string) => void;
  onCardPointerDown: (id: string, event: PointerEvent<HTMLElement>) => void;
}) {
  const m = useMessages();
  const [previewRef, visible, scale] = useOnScreenScale<HTMLDivElement>();
  return (
    <div data-dock-card={entry.id} data-dock-card-category={entry.category}
      onPointerDown={(event) => {
        const target = event.target as Element;
        if (target.closest("button")) return;
        if (event.pointerType === "touch" && !target.closest("[data-dock-handle]")) return;
        onCardPointerDown(entry.id, event);
      }}
      className="flex cursor-grab flex-col gap-2 rounded-md border border-app-border bg-app-bg p-2 select-none">
      <div className="flex items-center justify-between gap-2">
        <span data-dock-handle aria-hidden="true" className="-my-1 -ml-1 flex h-8 w-6 shrink-0 touch-none items-center justify-center text-app-text-muted"><GripVertical size={14} /></span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.label}</span>
        <Button type="button" variant="app-outline" onClick={() => onAdd(entry.id)} aria-label={m.spectate_dock_add({ panel: entry.label })}>+</Button>
      </div>
      <div ref={previewRef} data-dock-preview className="relative w-full overflow-hidden rounded border border-app-border"
        style={{ aspectRatio: `${PREVIEW_WIDTH} / ${PREVIEW_HEIGHT}` }}>
        {visible && <div inert className="pointer-events-none absolute top-0 left-0 origin-top-left"
          style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, transform: `scale(${scale})` }}>{entry.preview}</div>}
      </div>
    </div>
  );
}

export function SpectateDockCatalog({ entries, onAdd, onCancel, onDone, onCardPointerDown }: {
  entries: readonly DockCatalogEntry[];
  onAdd: (id: string) => void;
  onCancel: () => void;
  onDone: () => void;
  onCardPointerDown: (id: string, event: PointerEvent<HTMLElement>) => void;
}) {
  const m = useMessages();
  const headingId = useId();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const labels = dockCategoryLabels(m), hints = dockCategoryHints(m);
  const groups = useMemo(() => DOCK_CATEGORIES
    .map((category) => ({ category, entries: entries.filter((entry) => entry.category === category) }))
    .filter((group) => group.entries.length > 0), [entries]);
  const needle = query.trim().toLocaleLowerCase();
  const shown = groups
    .filter((group) => filter === "all" || group.category === filter)
    .map((group) => ({ ...group, entries: needle ? group.entries.filter((entry) => entry.label.toLocaleLowerCase().includes(needle)) : group.entries }))
    .filter((group) => group.entries.length > 0);
  const chip = (value: Filter, label: string, count: number) => (
    <Button key={value} type="button" variant={filter === value ? "app-outline" : "app-ghost"} data-dock-category={value} aria-pressed={filter === value}
      onClick={() => setFilter(value)} className={`h-7 gap-1.5 px-2.5 text-app-label ${filter === value ? "border-app-accent text-app-accent" : ""}`}>
      {label}<span className="tabular-nums text-app-text-muted">{count}</span>
    </Button>
  );
  return (
    <section data-dock-catalog role="region" aria-label={m.spectate_dock_catalog_title()}
      className="absolute inset-0 z-20 flex flex-col overflow-y-auto bg-app-bg/95 backdrop-blur-sm">
      <div className="sticky top-0 z-10 border-b border-app-border bg-app-bg/95 px-4 pt-4 pb-3 backdrop-blur-sm">
        <header className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{m.spectate_dock_catalog_title()}</h2>
            <p className="text-sm text-app-text-muted">{m.spectate_dock_catalog_hint()}</p>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="app-ghost" onClick={onCancel}>{m.spectate_dock_cancel()}</Button>
            <Button type="button" variant="app-outline" onClick={onDone}>{m.spectate_dock_done()}</Button>
          </div>
        </header>
        {entries.length > 0 && <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex min-w-48 flex-1 items-center sm:max-w-64">
            <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-app-text-muted" />
            <input type="search" data-dock-search value={query} onChange={(event) => setQuery(event.target.value)} placeholder={m.spectate_dock_search()} aria-label={m.spectate_dock_search()}
              className="h-7 w-full rounded-md border border-app-border bg-app-bg pr-2 pl-7 text-app-label placeholder:text-app-text-muted focus-visible:border-app-accent focus-visible:outline-2 focus-visible:outline-app-accent" />
          </label>
          <div role="group" aria-label={m.spectate_dock_categories()} className="flex flex-wrap gap-1">
            {chip("all", m.spectate_dock_category_all(), entries.length)}
            {groups.map((group) => chip(group.category, labels[group.category], group.entries.length))}
          </div>
        </div>}
      </div>
      <div className="flex flex-col gap-6 p-4">
        {entries.length === 0
          ? <p className="text-sm text-app-text-muted">{m.spectate_dock_catalog_empty()}</p>
          : shown.length === 0
            ? <p role="status" className="text-sm text-app-text-muted">{m.spectate_dock_search_empty()}</p>
            : shown.map((group) => <section key={group.category} data-dock-category-section={group.category} aria-labelledby={`${headingId}-${group.category}`}>
                <div className="mb-2">
                  <h3 id={`${headingId}-${group.category}`} className="text-app-label font-semibold">{labels[group.category]}</h3>
                  <p className="text-app-detail text-app-text-muted">{hints[group.category]}</p>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
                  {group.entries.map((entry) => <DockCatalogCard key={entry.id} entry={entry} onAdd={onAdd} onCardPointerDown={onCardPointerDown} />)}
                </div>
              </section>)}
      </div>
    </section>
  );
}
