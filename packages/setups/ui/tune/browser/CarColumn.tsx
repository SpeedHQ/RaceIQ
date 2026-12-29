import { useState } from "react";
import { STUDIO_CAR_IMAGE_CLASS, useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TuneRow } from "./types";
import { setupCountLabel } from "./row-text";
import { CARD, LIST_ROW, QUIET } from "./styles";

export interface CarGroup {
  carId: string;
  name: string;
  imageId: string | null;
  rows: TuneRow[];
}

export function groupByCar(rows: readonly TuneRow[], carNames: Record<string, string>): CarGroup[] {
  const groups = new Map<string, CarGroup>();
  for (const row of rows) {
    const group = groups.get(row.carId);
    if (group) group.rows.push(row);
    else groups.set(row.carId, { carId: row.carId, name: carNames[row.carId] ?? row.carId, imageId: row.carImageId === undefined ? row.carId : row.carImageId, rows: [row] });
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function CarPicture({ gameId, carId }: { gameId: GameId; carId: string }) {
  const car = useDashboardCar(gameId, carId, true);
  const [failedUrl, setFailedUrl] = useState<string>();
  const url = car?.imageUrl || car?.specs?.imageUrl;
  if (!url || url === failedUrl) return null;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailedUrl(url)}
      className={`mb-2 block h-[62px] w-full shrink-0 ${car?.studioImage ? STUDIO_CAR_IMAGE_CLASS : "object-contain"}`}
    />
  );
}

/** The cars that have setups: a column beside them, or a strip above them in a narrow workspace. */
export function CarColumn({ gameId, cars, selectedId, onSelect }: { gameId: GameId; cars: readonly CarGroup[]; selectedId: string; onSelect: (carId: string) => void }) {
  return (
    <div
      role="group"
      aria-label={m.label_cars()}
      className={`flex gap-1 overflow-x-auto p-2 [scrollbar-width:thin] @min-[1000px]/workspace:min-h-0 @min-[1000px]/workspace:flex-col @min-[1000px]/workspace:overflow-x-hidden @min-[1000px]/workspace:overflow-y-auto ${CARD}`}
    >
      {cars.map((car) => (
        <button
          key={car.carId}
          type="button"
          aria-pressed={car.carId === selectedId}
          onClick={() => onSelect(car.carId)}
          className={`flex w-[168px] shrink-0 flex-col justify-end px-3 py-[10px] hover:bg-app-card-raised aria-pressed:bg-app-selected @min-[1000px]/workspace:w-full ${LIST_ROW}`}
        >
          {car.imageId !== null && <CarPicture gameId={gameId} carId={car.imageId} />}
          <b className="line-clamp-2 w-full font-semibold [overflow-wrap:anywhere]">{car.name}</b>
          <span className={QUIET}>{setupCountLabel(car.rows.length)}</span>
        </button>
      ))}
    </div>
  );
}
