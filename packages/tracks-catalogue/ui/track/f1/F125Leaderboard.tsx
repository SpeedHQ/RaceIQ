import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { m } from "@raceiq/client-platform/messages";
import { useF125TrackData, useF125TrackSlug } from "./use-f125-track-data";

export function F125Leaderboard({ trackId }: { trackId: string }) {
  const trackSlug = useF125TrackSlug(trackId);
  const { data: trackData } = useF125TrackData(trackSlug);

  const leaderboard = trackData?.leaderboard;
  if (!leaderboard?.length) return null;

  return (
    <div className="flex flex-col min-h-0 flex-1 overflow-hidden">
      <div className="flex items-center gap-2 mb-2 shrink-0">
        <div className="text-app-label text-app-text-muted uppercase tracking-wider">{m.f125lb_f1laps_leaderboard()}</div>
        <a href={`https://www.f1laps.com/f1-25/leaderboard/${trackSlug}/`} target="_blank" rel="noopener noreferrer" className="text-app-compact hover:underline">
          {m.f125lb_view_full()}
        </a>
      </div>
      <div className="overflow-y-auto flex-1">
        <Table className="w-full">
          <TableHeader>
            <TableRow>
              <TableHead>{m.f125lb_player()}</TableHead>
              <TableHead>{m.f125lb_team()}</TableHead>
              <TableHead className="text-right">{m.label_time()}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {leaderboard.map((e) => (
              <TableRow key={e.rank}>
                <TableCell className="font-semibold">{e.player}</TableCell>
                <TableCell>{e.team}</TableCell>
                <TableCell className="text-right font-mono tabular-nums">{e.lapTime}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
