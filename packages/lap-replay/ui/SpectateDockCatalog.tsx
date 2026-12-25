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
  onAdd: (id: string, button: HTMLElement) => void;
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
        <Button type="button" variant="app-outline" data-dock-add={entry.id} onClick={(event) => onAdd(entry.id, event.currentTarget)} aria-label={m.spectate_dock_add({ panel: entry.label })}
          className="size-8 min-h-8 min-w-8 shrink-0 p-0 focus-visible:outline-2 focus-visible:outline-app-accent">+</Button>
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
  const rootRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef<{ removed: string; next: string | null } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const labels = dockCategoryLabels(m), hints = dockCategoryHints(m);
  const needle = query.trim().toLocaleLowerCase();
  const matches = (entry: DockCatalogEntry) => !needle || entry.label.toLocaleLowerCase().includes(needle);
  const groups = useMemo(() => DOCK_CATEGORIES
    .map((category) => ({ category, entries: entries.filter((entry) => entry.category === category) }))
    .filter((group) => group.entries.length > 0), [entries]);
  const shown = groups
    .filter((group) => filter === "all" || group.category === filter)
    .map((group) => ({ ...group, entries: group.entries.filter(matches) }))
    .filter((group) => group.entries.length > 0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    if (entries.some((entry) => entry.id === pending.removed)) return;
    const root = rootRef.current;
    const target = pending.next && root?.querySelector<HTMLElement>(`[data-dock-card="${CSS.escape(pending.next)}"] [data-dock-add]`);
    (target || searchRef.current || root?.querySelector<HTMLElement>("[data-dock-done]"))?.focus();
  }, [entries]);
  const add = (id: string, button: HTMLElement) => {
    const cards = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-dock-card]") ?? []);
    const at = cards.findIndex((card) => card.contains(button));
    const neighbour = cards[at + 1] ?? cards[at - 1];
    pendingFocus.current = { removed: id, next: neighbour?.dataset.dockCard ?? null };
    onAdd(id);
  };
  const chip = (value: Filter, label: string, count: number) => (
    <Button key={value} type="button" variant={filter === value ? "app-outline" : "app-ghost"} data-dock-category={value} aria-pressed={filter === value}
      onClick={() => setFilter(value)} className={`h-7 gap-1.5 px-2.5 text-app-label ${filter === value ? "border-app-accent text-app-accent" : ""}`}>
      {label}<span className="tabular-nums text-app-text-muted">{count}</span>
    </Button>
  );
  return (
    <section ref={rootRef} data-dock-catalog role="region" aria-label={m.spectate_dock_catalog_title()} className="flex h-full w-full min-w-0 flex-col">
      <div className="sticky top-0 z-10 shrink-0 border-b border-app-border bg-app-bg px-3 pt-3 pb-3">
        <header className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{m.spectate_dock_catalog_title()}</h2>
            <p className="text-sm text-app-text-muted">{m.spectate_dock_catalog_hint()}</p>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="app-ghost" data-dock-cancel onClick={onCancel}>{m.spectate_dock_cancel()}</Button>
            <Button type="button" variant="app-outline" data-dock-done onClick={onDone}>{m.spectate_dock_done()}</Button>
          </div>
        </header>
        {entries.length > 0 && <div className="flex flex-col gap-2">
          <label className="relative flex w-full items-center">
            <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-app-text-muted" />
            <input ref={searchRef} type="search" data-dock-search value={query} onChange={(event) => setQuery(event.target.value)} placeholder={m.spectate_dock_search()} aria-label={m.spectate_dock_search()}
              className="h-8 w-full rounded-md border border-app-border bg-app-bg pr-2 pl-7 text-app-label placeholder:text-app-text-muted focus-visible:border-app-accent focus-visible:outline-2 focus-visible:outline-app-accent" />
          </label>
          <div role="group" aria-label={m.spectate_dock_categories()} className="flex flex-wrap gap-1">
            {chip("all", m.spectate_dock_category_all(), entries.filter(matches).length)}
            {groups.map((group) => chip(group.category, labels[group.category], group.entries.filter(matches).length))}
          </div>
        </div>}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-3">
        {entries.length === 0
          ? <p className="text-sm text-app-text-muted">{m.spectate_dock_catalog_empty()}</p>
          : shown.length === 0
            ? <p role="status" className="text-sm text-app-text-muted">{m.spectate_dock_search_empty()}</p>
            : shown.map((group) => <section key={group.category} data-dock-category-section={group.category} aria-labelledby={`${headingId}-${group.category}`}>
                <div className="mb-2">
                  <h3 id={`${headingId}-${group.category}`} className="text-app-label font-semibold">{labels[group.category]}</h3>
                  <p className="text-app-detail text-app-text-muted">{hints[group.category]}</p>
                </div>
                <div className="flex flex-col gap-3">
                  {group.entries.map((entry) => <DockCatalogCard key={entry.id} entry={entry} onAdd={add} onCardPointerDown={onCardPointerDown} />)}
                </div>
              </section>)}
      </div>
    </section>
  );
}
