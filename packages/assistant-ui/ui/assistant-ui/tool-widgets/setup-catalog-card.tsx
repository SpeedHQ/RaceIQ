import { useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import type { ToolWidgetData } from "@raceiq/shared/integrations/ai/tool-widgets";
import { ValueMarker, ValueTrack } from "./value-track";
import { WidgetCard } from "./widget-card";
import { formatValue } from "./widget-format";

type Catalog = ToolWidgetData<"compare_f1_setup_to_catalog">;
type Reference = Catalog["references"][number];

interface SetupField {
  label: () => string;
  unit?: string;
  digits?: number;
}

const FIELDS = new Map<string, SetupField>(Object.entries({
  frontWing: { label: m.f1setupmodal_label_front_wing },
  rearWing: { label: m.f1setupmodal_label_rear_wing },
  diffOnThrottle: { label: m.f1setupmodal_label_differential_on_throttle, unit: "%" },
  diffOffThrottle: { label: m.f1setupmodal_label_differential_off_throttle, unit: "%" },
  frontCamber: { label: m.f1setupmodal_label_front_camber, unit: "°", digits: 2 },
  rearCamber: { label: m.f1setupmodal_label_rear_camber, unit: "°", digits: 2 },
  frontToe: { label: m.f1setupmodal_label_front_toe, unit: "°", digits: 2 },
  rearToe: { label: m.f1setupmodal_label_rear_toe, unit: "°", digits: 2 },
  frontSuspension: { label: m.f1setupmodal_label_front_suspension },
  rearSuspension: { label: m.f1setupmodal_label_rear_suspension },
  frontAntiRollBar: { label: m.f1setupmodal_label_front_anti_roll_bar },
  rearAntiRollBar: { label: m.f1setupmodal_label_rear_anti_roll_bar },
  frontRideHeight: { label: m.f1setupmodal_label_front_ride_height },
  rearRideHeight: { label: m.f1setupmodal_label_rear_ride_height },
  brakePressure: { label: m.f1setupmodal_label_brake_pressure, unit: "%" },
  frontBrakeBias: { label: m.f1setupmodal_label_brake_bias, unit: "%" },
  frontLeftTyrePressure: { label: m.f1setupmodal_label_front_left_pressure, unit: " psi", digits: 1 },
  frontRightTyrePressure: { label: m.f1setupmodal_label_front_right_pressure, unit: " psi", digits: 1 },
  rearLeftTyrePressure: { label: m.f1setupmodal_label_rear_left_pressure, unit: " psi", digits: 1 },
  rearRightTyrePressure: { label: m.f1setupmodal_label_rear_right_pressure, unit: " psi", digits: 1 },
}));

/** One axis per field over every setup in the result, so it stays put when another reference is chosen. */
function fieldAxis(field: string, { currentSetup, references }: Catalog): { min: number; max: number } {
  const values = [currentSetup, ...references.map(({ setup }) => setup)].flatMap((setup) => setup[field] ?? []);
  return { min: Math.min(...values), max: Math.max(...values) };
}

function FieldRow({ field, yours, theirs, catalog }: { field: string; yours: number; theirs: number; catalog: Catalog }) {
  const { label, unit = "", digits } = FIELDS.get(field) ?? { label: () => field };
  return (
    <tr className="align-top">
      <th scope="row" className="py-1 pr-2 text-left font-normal">
        {label()}
        <ValueTrack {...fieldAxis(field, catalog)} from={yours} to={theirs} />
      </th>
      <td className="py-1 pr-2 text-right whitespace-nowrap tabular-nums">{formatValue(yours, digits)}{unit}</td>
      <td className="py-1 text-right font-semibold whitespace-nowrap tabular-nums">{formatValue(theirs, digits)}{unit}</td>
    </tr>
  );
}

function FieldTable({ catalog, reference }: { catalog: Catalog; reference: Reference }) {
  const shared = Object.keys(reference.setup).filter((field) => catalog.currentSetup[field] !== undefined);
  const different = shared.filter((field) => reference.delta[field] !== undefined);
  const matching = shared.length - different.length;
  return (
    <>
      {different.length > 0 && (
        <table className="w-full">
          <thead className="text-app-compact text-app-text-muted">
            <tr>
              <td />
              <th scope="col" className="pr-2 text-right font-normal"><ValueMarker filled={false} className="mr-1 inline-block align-middle" />{m.lap_pace_you()}</th>
              <th scope="col" className="text-right font-normal"><ValueMarker filled className="mr-1 inline-block align-middle" />{m.ai_widget_catalog_reference()}</th>
            </tr>
          </thead>
          <tbody>
            {different.map((field) => (
              <FieldRow key={field} field={field} yours={catalog.currentSetup[field]!} theirs={reference.setup[field]!} catalog={catalog} />
            ))}
          </tbody>
        </table>
      )}
      {matching > 0 && <p className="text-app-compact text-app-text-muted">{m.ai_widget_catalog_same({ count: matching })}</p>}
    </>
  );
}

export function SetupCatalogCard({ catalog }: { catalog: Catalog }) {
  const { references, trackName } = catalog;
  const [rank, setRank] = useState<number | null>(null);
  const reference = references.find((candidate) => candidate.rank === rank) ?? references.reduce((best, candidate) => (candidate.rank < best.rank ? candidate : best));
  return (
    <WidgetCard
      title={m.ai_widget_catalog_title()}
      subtitle={[trackName, reference.lapTime, reference.author, reference.weather].filter(Boolean).join(" · ")}
    >
      {references.length > 1 && (
        <div className="overflow-x-auto">
          <ToggleGroup03
            ariaLabel={m.ai_widget_catalog_reference()}
            options={references.map((candidate) => ({ value: String(candidate.rank), label: `#${candidate.rank}` }))}
            value={String(reference.rank)}
            onValueChange={(value) => setRank(Number(value))}
          />
        </div>
      )}
      <FieldTable catalog={catalog} reference={reference} />
    </WidgetCard>
  );
}
