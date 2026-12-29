import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { piClass } from "@raceiq/frontend-pure/pi-class";
import { STUDIO_CAR_IMAGE_CLASS } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { m } from "@raceiq/client-platform/messages";
import type { LogbookCar } from "./cars";
import { FOCUS, PRESSABLE, SECTION_HEADING, SMALL_DIM } from "./styles";

export function LogbookPage({ children }: { children: ReactNode }) {
  return <div className="text-app-subtext leading-[1.45] text-app-text tabular-nums [color-scheme:dark]">{children}</div>;
}

export function PageStatus({ isError, loading, retry }: { isError: boolean; loading: string; retry: () => void }) {
  if (!isError) return <p role="status" className="text-app-text-dim">{loading}</p>;
  return (
    <p role="alert">
      {m.logbook_load_error()}{" "}
      <button type="button" className="cursor-pointer underline" onClick={retry}>{m.label_retry()}</button>
    </p>
  );
}

export function TitleBar({ title, placeholder, query, onQuery }: { title: string; placeholder: string; query: string; onQuery: (query: string) => void }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <h1 className="mr-2 text-app-visualization-value leading-[1.2] font-semibold tracking-logbook-heading">{title}</h1>
      <input
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        className={`w-[220px] min-w-0 rounded-[6px] border border-app-border-input bg-app-surface px-[10px] py-[7px] placeholder:text-(--logbook-placeholder) hover:border-app-border-hover ${FOCUS}`}
      />
    </div>
  );
}

export function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="py-10 text-app-text-muted">{children}</p>;
}

interface FilmItem {
  id: string;
  name: string;
  when: string;
  picture: ReactNode;
}

export const FILM_PICTURE = "mb-2 h-[62px] w-full";

export function Filmstrip({ label, items, selectedId, onSelect }: { label: string; items: FilmItem[]; selectedId: string; onSelect: (id: string) => void }) {
  return (
    <div role="group" aria-label={label} className="mb-5 flex gap-2 overflow-x-auto px-[2px] pt-[2px] pb-3 [scrollbar-color:auto] [scrollbar-width:thin]">
      {items.map((item) => {
        const selected = item.id === selectedId;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={selected}
            data-testid={`logbook-film-${item.id}`}
            onClick={() => onSelect(item.id)}
            className={`flex min-w-0 flex-[0_0_168px] flex-col items-stretch justify-center rounded-[8px] border px-3 py-[10px] ${PRESSABLE} ${selected ? "border-app-accent bg-app-accent/15" : "border-app-border hover:bg-(--logbook-row-hover)"}`}
          >
            {item.picture}
            <b className="block truncate font-medium">{item.name}</b>
            <span>
              <span className={SMALL_DIM}>{item.when}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** A car photo, or nothing when the game has none or it fails to load. */
export function CarPhoto({ car: { imageUrl, studioImage }, className }: { car: LogbookCar; className: string }) {
  const { key, src, onError } = useCarImageSource(useGameId(), imageUrl);
  if (!src) return null;
  return <img key={key} src={src} alt="" decoding="async" loading="lazy" onError={onError} className={`block ${studioImage ? STUDIO_CAR_IMAGE_CLASS : "object-contain"} ${className}`} />;
}

export function PiTag({ pi }: { pi: number }) {
  const name = piClass(pi);
  const color = `var(--logbook-pi-${name.toLowerCase()})`;
  return (
    <span className="inline-flex overflow-hidden rounded-[3px] align-middle text-app-label leading-none font-bold">
      <span className="px-[5px] py-[3px] text-app-on-filled" style={{ background: color }}>{name}</span>
      <span className="px-[5px] py-[3px]" style={{ color, background: `color-mix(in srgb, ${color} 16%, transparent)` }}>{pi}</span>
    </span>
  );
}

export function ActionLink({ to, main, children }: { to: string; main?: boolean; children: ReactNode }) {
  const look = main
    ? "border-app-accent bg-app-accent font-semibold text-app-on-filled hover:bg-app-accent-hover"
    : "border-app-border-input bg-app-surface hover:border-app-border-hover hover:bg-app-surface-hover";
  return (
    <Link to={to as never} className={`rounded-[6px] border px-[13px] py-[7px] ${PRESSABLE} ${look}`}>
      {children}
    </Link>
  );
}

export function ActionRow({ children }: { children: ReactNode }) {
  return <div className="mt-[18px] flex flex-wrap gap-[10px]">{children}</div>;
}

export function DetailTitle({ children }: { children: ReactNode }) {
  return <h2 className="mb-1 text-logbook-title leading-[1.2] font-semibold tracking-logbook-title @max-[585px]/workspace:text-logbook-title-compact">{children}</h2>;
}

export function BigFigure({ children }: { children: ReactNode }) {
  return <p className="mt-[18px] mb-[2px] text-logbook-figure leading-[1.1] font-semibold tracking-logbook-figure">{children}</p>;
}

/** Bordered rows under a heading. `columns` is a grid-template-columns value; every row supplies one cell per column. */
export function DetailList({ title, columns, rows }: { title: string; columns: string; rows: { key: string | number; cells: ReactNode }[] }) {
  return (
    <section>
      <h2 className={SECTION_HEADING}>{title}</h2>
      <div className="mt-2">
        {rows.map((row) => (
          <div key={row.key} className="grid items-center gap-[14px] border-b border-app-border py-[9px]" style={{ gridTemplateColumns: columns }}>
            {row.cells}
          </div>
        ))}
      </div>
    </section>
  );
}

export function LapTimeCell({ children }: { children: string | null }) {
  return children ? <b className="text-right font-bold">{children}</b> : <span className={`text-right ${SMALL_DIM}`}>{m.logbook_no_valid_lap()}</span>;
}

export function GainText({ gain }: { gain: number }) {
  return <span className="text-status-success">{m.logbook_seconds_faster({ seconds: gain.toFixed(3) })}</span>;
}
