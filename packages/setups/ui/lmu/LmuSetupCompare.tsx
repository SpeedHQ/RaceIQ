import { diffSVM, type SvmDocument, type SvmDiff } from "@raceiq/game-lmu-metadata/setups/svm";
import { getSvmFieldDescriptor } from "@raceiq/game-lmu-metadata/setups/fields";
import { m } from "@raceiq/client-platform/messages";
import { lmuSettingValue } from "./lmu-setup-editor-adapter";
import { Button } from "@raceiq/client-ui/button";
import { Badge } from "@raceiq/client-ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { lmuPageName, lmuSettingName } from "./lmu-setup-labels";

interface LmuSetupCompareProps { a: SvmDocument; b: SvmDocument; onExplain?: (parameterId: string) => void }

function diffKind(kind: SvmDiff["kind"]): string {
  if (kind === "changed") return m.lmu_setup_diff_changed();
  if (kind === "added") return m.lmu_setup_diff_added();
  return m.lmu_setup_diff_removed();
}

function describeField(entry: SvmDiff): { text: string; parameterId?: string } {
  const descriptor = getSvmFieldDescriptor(entry.id);
  if (!descriptor) return { text: entry.id };
  const params: Record<string, string> = {
    "FRONTLEFT.PressureSetting": "pressure", "FRONTRIGHT.PressureSetting": "pressure", "REARLEFT.PressureSetting": "pressure", "REARRIGHT.PressureSetting": "pressure",
    "FRONTLEFT.CamberSetting": "camber", "FRONTRIGHT.CamberSetting": "camber", "REARLEFT.CamberSetting": "camber", "REARRIGHT.CamberSetting": "camber",
    "SUSPENSION.FrontToeInSetting": "toe", "SUSPENSION.RearToeInSetting": "toe", "SUSPENSION.FrontAntiSwaySetting": "arbF", "SUSPENSION.RearAntiSwaySetting": "arbR",
    "FRONTLEFT.SpringSetting": "springF", "FRONTRIGHT.SpringSetting": "springF", "REARLEFT.SpringSetting": "springR", "REARRIGHT.SpringSetting": "springR",
    "FRONTLEFT.RideHeightSetting": "rideHeightF", "FRONTRIGHT.RideHeightSetting": "rideHeightF", "REARLEFT.RideHeightSetting": "rideHeightR", "REARRIGHT.RideHeightSetting": "rideHeightR",
    "GENERAL.FuelSetting": "fuelRatio", "GENERAL.VirtualEnergySetting": "virtualEnergy", "CONTROLS.RearBrakeSetting": "brakeBias", "CONTROLS.BrakePressureSetting": "brakePressure",
    "ENGINE.RegenerationMapSetting": "regen", "ENGINE.ElectricMotorMapSetting": "motorMap", "DRIVELINE.DiffPowerSetting": "diffPower", "DRIVELINE.DiffCoastSetting": "diffCoast", "DRIVELINE.DiffPreloadSetting": "diffPreload",
  };
  const parameterId = params[entry.id];
  return { text: `${lmuPageName(descriptor.pageId)} · ${lmuSettingName(entry.id)}`, ...(parameterId ? { parameterId } : {}) };
}

export function LmuSetupCompare({ a, b, onExplain }: LmuSetupCompareProps) {
  const different = (a.carId && b.carId ? a.carId !== b.carId : a.carName.toLowerCase() !== b.carName.toLowerCase()) || a.className !== b.className;
  const diff = diffSVM(a, b);
  return <div className="flex flex-col gap-4">
    {different && <p role="note" className="rounded border border-status-warning/40 bg-status-warning/10 p-3 text-app-subtext">{m.lmu_setup_different_cars()}</p>}
    {!diff.length ? <p className="rounded border border-app-border p-4 text-app-text-muted">{m.lmu_setup_compare_equal()}</p> : <Table>
      <TableHeader><TableRow><TableHead>{m.lmu_setup_compare_field()}</TableHead><TableHead>{m.lmu_setup_compare_change()}</TableHead><TableHead>{m.lmu_setup_compare_before()}</TableHead><TableHead>{m.lmu_setup_compare_after()}</TableHead><TableHead>{m.lmu_setup_compare_explain()}</TableHead></TableRow></TableHeader>
      <TableBody>{diff.map((entry) => { const field = describeField(entry); return <TableRow key={entry.id}>
        <TableCell>{field.text}<div className="text-app-caption text-app-text-muted">{entry.id}</div></TableCell>
        <TableCell><Badge variant={entry.kind === "changed" ? "info" : "warning"}>{diffKind(entry.kind)}</Badge></TableCell>
        <TableCell>{entry.before ? <>{lmuSettingValue(a.settings.get(entry.id)!)} · {m.lmu_setup_index()} {entry.before.index}</> : "—"}</TableCell>
        <TableCell>{entry.after ? <>{lmuSettingValue(b.settings.get(entry.id)!)} · {m.lmu_setup_index()} {entry.after.index}</> : "—"}</TableCell>
        <TableCell>{onExplain && field.parameterId ? <Button variant="link" size="sm" onClick={() => onExplain(field.parameterId!)}>{m.lmu_setup_parameter_explanation()}</Button> : "—"}</TableCell>
      </TableRow>; })}</TableBody>
    </Table>}
  </div>;
}
