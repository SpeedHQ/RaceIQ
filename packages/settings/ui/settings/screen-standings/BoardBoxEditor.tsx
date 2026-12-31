import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { m } from "@raceiq/client-platform/messages";
import type { ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";
import { SCREEN_STANDINGS_LAYOUTS } from "@raceiq/shared/telemetry/live/screen-standings-layouts";
import { dragCorner, moveBox, resizeBox, type BoardBox, type BoxCorner, type BoxLimits, type ImageSize } from "./board-box";

const ARROWS: Record<string, [dx: number, dy: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** A held key repeats, and would need minutes to cross the image one pixel at a time. */
const HELD_KEY_STEP = 8;

const HANDLES: Record<BoxCorner, string> = {
  nw: "-top-5 -left-5 cursor-nwse-resize",
  ne: "-top-5 -right-5 cursor-nesw-resize",
  sw: "-bottom-5 -left-5 cursor-nesw-resize",
  se: "-right-5 -bottom-5 cursor-nwse-resize",
};
const CORNERS = Object.keys(HANDLES) as BoxCorner[];

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  start: BoardBox;
  corner: BoxCorner | null;
  imagePixelsPerScreenPixel: number;
}

function BoardGuides({ gameId }: { gameId: ScreenStandingsGame }) {
  const { region, rows, columns } = SCREEN_STANDINGS_LAYOUTS[gameId];
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${region.width} ${region.height}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full">
      {Array.from({ length: rows.count }, (_, row) => Object.entries(columns).map(([column, [left, right]]) => (
        <rect key={`${row}-${column}`} x={left} y={rows.top + row * rows.step} width={right - left} height={rows.height} vectorEffect="non-scaling-stroke" className="fill-none stroke-app-accent" />
      )))}
    </svg>
  );
}

interface Props {
  gameId: ScreenStandingsGame;
  src: string;
  /** Null until the image has loaded. */
  placed: { box: BoardBox; limits: BoxLimits } | null;
  helpId: string;
  onImageSize: (size: ImageSize) => void;
  onChange: (box: BoardBox) => void;
}

export function BoardBoxEditor({ gameId, src, placed, helpId, onImageSize, onChange }: Props) {
  const imageRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<Drag | null>(null);

  function beginDrag(event: PointerEvent<HTMLElement>, { box, limits }: NonNullable<Props["placed"]>) {
    if (event.button !== 0 || dragRef.current || !imageRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const corner = event.target instanceof HTMLElement ? event.target.dataset.corner as BoxCorner | undefined : undefined;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      start: box,
      corner: corner ?? null,
      imagePixelsPerScreenPixel: limits.image.width / imageRef.current.getBoundingClientRect().width,
    };
  }

  function drag(event: PointerEvent<HTMLElement>, limits: BoxLimits) {
    const current = dragRef.current;
    if (current?.pointerId !== event.pointerId) return;
    const dx = (event.clientX - current.startX) * current.imagePixelsPerScreenPixel;
    const dy = (event.clientY - current.startY) * current.imagePixelsPerScreenPixel;
    onChange(current.corner ? dragCorner(current.start, current.corner, dx, dy, limits) : moveBox(current.start, dx, dy, limits));
  }

  function endDrag(event: PointerEvent<HTMLElement>, cancelled: boolean) {
    const current = dragRef.current;
    if (current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (cancelled) onChange(current.start);
  }

  function handleKey(event: KeyboardEvent<HTMLElement>, { box, limits }: NonNullable<Props["placed"]>) {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = event.repeat ? HELD_KEY_STEP : 1;
    const [dx, dy] = [arrow[0] * step, arrow[1] * step];
    onChange(event.shiftKey ? resizeBox(box, box.width + dx + dy * limits.aspect, limits) : moveBox(box, dx, dy, limits));
    const element = event.currentTarget;
    requestAnimationFrame(() => element.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }

  const image = placed?.limits.image;
  return (
    // Padding keeps the corner handles reachable when the box touches an edge.
    <div className="min-w-0 overflow-x-auto rounded-lg bg-app-bg p-5">
      <div className="relative mx-auto min-w-[40rem]" style={image && { maxWidth: `calc(max(18rem, 100dvh - 31rem) * ${image.width / image.height})` }}>
        <img
          ref={imageRef}
          src={src}
          alt={m.settings_standings_snapshot_alt()}
          width={image?.width}
          height={image?.height}
          draggable={false}
          className="block h-auto w-full select-none"
          onLoad={({ currentTarget }) => onImageSize({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
        />
        {placed && (
          <div
            role="group"
            tabIndex={0}
            aria-label={m.settings_standings_area()}
            aria-describedby={helpId}
            className="absolute cursor-move touch-none outline-2 outline-app-accent select-none focus-visible:outline-4 focus-visible:outline-offset-2"
            style={{
              left: `${placed.box.x / placed.limits.image.width * 100}%`,
              top: `${placed.box.y / placed.limits.image.height * 100}%`,
              width: `${placed.box.width / placed.limits.image.width * 100}%`,
              height: `${placed.box.height / placed.limits.image.height * 100}%`,
            }}
            onPointerDown={(event) => beginDrag(event, placed)}
            onPointerMove={(event) => drag(event, placed.limits)}
            onPointerUp={(event) => endDrag(event, false)}
            onPointerCancel={(event) => endDrag(event, true)}
            onKeyDown={(event) => handleKey(event, placed)}
          >
            <BoardGuides gameId={gameId} />
            {CORNERS.map((corner) => (
              <span key={corner} data-corner={corner} aria-hidden="true" className={`absolute flex size-10 items-center justify-center ${HANDLES[corner]}`}>
                <span className="pointer-events-none size-3 border-2 border-app-bg bg-app-accent" />
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
