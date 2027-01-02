import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { piClass } from "@raceiq/frontend-pure/pi-class";
import { STUDIO_CAR_IMAGE_CLASS } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { formatDriven } from "@/components/home/dashboard-format";
import type { LogbookCar } from "./cars";
import { CARD, FOCUS, PRESSABLE, SECTION_HEADING, SMALL_DIM } from "./styles";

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
    <div className="mb-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <h1 className="text-logbook-heading leading-[1.2] font-semibold tracking-logbook-heading">{title}</h1>
      <input
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        className={`h-[38px] w-[250px] min-w-0 rounded-full bg-app-card px-[18px] placeholder:text-app-text-muted hover:bg-app-card-raised @max-[585px]/workspace:w-full ${FOCUS}`}
      />
    </div>
  );
}

export function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="py-10 text-app-text-muted">{children}</p>;
}

interface PickerItem {
  id: string;
  name: string;
  drivenSeconds: number;
  picture: ReactNode;
}

export const PICKER_PICTURE = "h-[62px] w-full @min-[1180px]/workspace:h-10";

/** What the driver has driven: a list beside the selected one, or a strip above it when the workspace is too narrow for three columns. */
export function LogbookPicker({ label, items, selectedId, onSelect }: { label: string; items: PickerItem[]; selectedId: string; onSelect: (id: string) => void }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-w-0 gap-[14px] overflow-x-auto p-[2px] pb-2 [scrollbar-width:thin] @min-[980px]/workspace:col-span-full @min-[1180px]/workspace:sticky @min-[1180px]/workspace:top-[14px] @min-[1180px]/workspace:col-span-1 @min-[1180px]/workspace:max-h-[calc(100cqh-98px)] @min-[1180px]/workspace:flex-col @min-[1180px]/workspace:gap-1 @min-[1180px]/workspace:overflow-x-hidden @min-[1180px]/workspace:overflow-y-auto @min-[1180px]/workspace:rounded-app-card @min-[1180px]/workspace:bg-app-card @min-[1180px]/workspace:p-2"
    >
      {items.map((item) => {
        const selected = item.id === selectedId;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={selected}
            data-testid={`logbook-pick-${item.id}`}
            onClick={() => onSelect(item.id)}
            className={`flex w-[168px] shrink-0 flex-col justify-center rounded-app-card px-4 py-3 @min-[1180px]/workspace:grid @min-[1180px]/workspace:min-h-[62px] @min-[1180px]/workspace:w-auto @min-[1180px]/workspace:grid-cols-[52px_minmax(0,1fr)] @min-[1180px]/workspace:content-center @min-[1180px]/workspace:gap-x-3 @min-[1180px]/workspace:rounded-[15px] @min-[1180px]/workspace:px-[10px] @min-[1180px]/workspace:py-2 ${PRESSABLE} ${selected ? "bg-app-selected ring-2 ring-app-accent @min-[1180px]/workspace:ring-0" : "bg-app-card hover:bg-app-card-raised"}`}
          >
            <span className="mb-2 empty:hidden @min-[1180px]/workspace:row-span-2 @min-[1180px]/workspace:mb-0 @min-[1180px]/workspace:self-center">{item.picture}</span>
            <b className="block w-full truncate font-medium @min-[1180px]/workspace:col-start-2 @min-[1180px]/workspace:line-clamp-2 @min-[1180px]/workspace:leading-tight @min-[1180px]/workspace:whitespace-normal">{item.name}</b>
            <span className={`${SMALL_DIM} @min-[1180px]/workspace:col-start-2`}>{formatDriven(item.drivenSeconds)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The picker, the selected car or track, and everything else. The first two stay in view while the rest scrolls. */
export function LogbookColumns({ picker, detail, children }: { picker: ReactNode; detail: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-[14px] @min-[980px]/workspace:grid-cols-[minmax(0,13fr)_minmax(0,12fr)] @min-[1180px]/workspace:grid-cols-[232px_minmax(0,13fr)_minmax(0,12fr)]">
      {picker}
      {detail}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[14px]">{children}</div>
    </div>
  );
}

/** The selected car or track: its name and actions, its lead number, its picture in the space left over, and the rest at the bottom. */
export function DetailCard({ title, facts, actions, lead, picture, children }: { title: string; facts: ReactNode; actions?: ReactNode; lead?: ReactNode; picture: ReactNode; children: ReactNode }) {
  return (
    <section data-testid="logbook-detail" className="flex min-w-0 flex-col rounded-app-card bg-app-card px-7 pt-[26px] pb-7 @max-[585px]/workspace:px-[22px] @min-[980px]/workspace:sticky @min-[980px]/workspace:top-[14px] @min-[980px]/workspace:h-[calc(100cqh-98px)] @min-[980px]/workspace:overflow-y-auto">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-[1_1_12rem]">
          <h2 className="mb-1 text-logbook-title leading-[1.1] font-semibold tracking-logbook-title @max-[585px]/workspace:text-logbook-title-compact">{title}</h2>
          {facts}
        </div>
        {actions}
      </div>
      {lead && <div className="mt-5">{lead}</div>}
      {picture && <div className="relative my-5 h-[clamp(200px,52cqw,360px)] shrink-0 @min-[980px]/workspace:h-auto @min-[980px]/workspace:min-h-40 @min-[980px]/workspace:flex-1">{picture}</div>}
      <div className="mt-auto">{children}</div>
    </section>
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
    : "border-app-border-input hover:border-app-border-hover hover:bg-app-card-raised";
  return (
    <Link to={to} className={`rounded-full border px-[18px] py-2 ${PRESSABLE} ${look}`}>
      {children}
    </Link>
  );
}

export function ActionRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-[10px]">{children}</div>;
}

export function BigFigure({ children }: { children: string }) {
  return <p className={`mb-[10px] leading-[1.1] font-semibold tracking-logbook-figure ${/\d/.test(children) ? "text-logbook-figure" : "text-logbook-title-compact"}`}><DotNumber value={children} /></p>;
}

/** Rows under a heading. `columns` is a grid-template-columns value; every row supplies one cell per column. */
export function DetailList({ title, columns, rows }: { title: string; columns: string; rows: { key: string | number; cells: ReactNode }[] }) {
  return (
    <section className={CARD}>
      <h2 className={SECTION_HEADING}>{title}</h2>
      <div className="mt-2 grid gap-x-[14px]" style={{ gridTemplateColumns: columns }}>
        {rows.map((row) => (
          <div key={row.key} className="col-span-full grid grid-cols-subgrid items-center border-b border-app-border py-[9px] last:border-b-0 last:pb-0">
            {row.cells}
          </div>
        ))}
      </div>
    </section>
  );
}

export function LapTimeCell({ children }: { children: string | null }) {
  return children ? <DotNumber value={children} className="justify-self-end text-app-body" /> : <span className={`text-right ${SMALL_DIM}`}>{m.logbook_no_valid_lap()}</span>;
}

export function GainText({ gain }: { gain: number }) {
  return <span className="text-status-success">{m.logbook_seconds_faster({ seconds: gain.toFixed(3) })}</span>;
}
