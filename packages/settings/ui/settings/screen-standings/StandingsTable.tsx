import { m } from "@raceiq/client-platform/messages";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";

interface StandingsTableRow {
  position: string;
  name: string | null;
  gap: string | null;
  penalty: string | null;
  /** Left out when the game's board has no such column. */
  pitStops?: number | null;
  /** Left out when the game's board has no such column. */
  inPit?: boolean | null;
}

const EMPTY_CELL = "–";

export function StandingsTable({ label, rows }: { label: string; rows: readonly StandingsTableRow[] }) {
  const hasPitStops = rows.some(({ pitStops }) => pitStops !== undefined);
  const showsPit = rows.some(({ inPit }) => inPit !== undefined);
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead>{m.label_position()}</TableHead>
          <TableHead>{m.settings_standings_name()}</TableHead>
          <TableHead>{m.sessions_col_gap()}</TableHead>
          <TableHead>{m.race_result_penalty()}</TableHead>
          {hasPitStops && <TableHead>{m.race_plan_summary_stops()}</TableHead>}
          {showsPit && <TableHead>{m.race_result_pit()}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => (
          <TableRow key={index}>
            <TableCell className="tabular-nums">{row.position}</TableCell>
            <TableCell className="text-app-text">{row.name ?? EMPTY_CELL}</TableCell>
            <TableCell className="tabular-nums">{row.gap ?? EMPTY_CELL}</TableCell>
            <TableCell className="tabular-nums">{row.penalty ?? EMPTY_CELL}</TableCell>
            {hasPitStops && <TableCell className="tabular-nums">{row.pitStops ?? EMPTY_CELL}</TableCell>}
            {showsPit && <TableCell>{row.inPit ? m.f1grid_pit_pitting() : EMPTY_CELL}</TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
