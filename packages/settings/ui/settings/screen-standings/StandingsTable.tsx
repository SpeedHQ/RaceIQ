import { m } from "@raceiq/client-platform/messages";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";

interface StandingsTableRow {
  position: string | null;
  name: string | null;
  gap: string | null;
  penalty: string | null;
}

const EMPTY_CELL = "–";

export function StandingsTable({ label, rows }: { label: string; rows: readonly StandingsTableRow[] }) {
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead>{m.label_position()}</TableHead>
          <TableHead>{m.settings_standings_name()}</TableHead>
          <TableHead>{m.sessions_col_gap()}</TableHead>
          <TableHead>{m.race_result_penalty()}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => (
          <TableRow key={index}>
            <TableCell className="tabular-nums">{row.position ?? EMPTY_CELL}</TableCell>
            <TableCell className="text-app-text">{row.name ?? EMPTY_CELL}</TableCell>
            <TableCell className="tabular-nums">{row.gap ?? EMPTY_CELL}</TableCell>
            <TableCell className="tabular-nums">{row.penalty ?? EMPTY_CELL}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
