import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { EMPTY_VALUE, formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import { COLOR_A, COLOR_B, compareSegmentKey, formatSectionTime } from "@/lib/comparison-utils";
import { m } from "@raceiq/client-platform/messages";
import type { SegmentTiming } from "./CompareTrackMap";

const HEAD_CLASS = "sticky top-0 z-10 bg-app-card shadow-[inset_0_-1px_0_var(--app-border)]";

const FASTER_CLASS = "font-bold text-[var(--delta-gain)]";

export function CompareSegmentTable({ segments, tableRef, title }: { segments: SegmentTiming[]; tableRef?: React.RefObject<HTMLTableSectionElement | null>; title?: string }) {
  if (segments.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-app-card bg-app-card px-3 py-2.5 @5xl/workspace:min-h-48">
      {title && <h2 className="px-2 pt-2 pb-1.5 text-app-heading font-semibold text-app-text">{title}</h2>}
      <Table containerClassName="min-h-0 overflow-auto rounded-none border-0" className="w-full text-app-label">
        <TableHeader>
          <TableRow>
            <TableHead className={HEAD_CLASS}>{m.compare_segment()}</TableHead>
            <TableHead className={`${HEAD_CLASS} text-right`}>
              <span style={{ color: COLOR_A }}>A</span>
            </TableHead>
            <TableHead className={`${HEAD_CLASS} text-right`}>
              <span style={{ color: COLOR_B }}>B</span>
            </TableHead>
            <TableHead className={`${HEAD_CLASS} text-right`}>
              <span style={{ color: COLOR_A }}>A</span> − <span style={{ color: COLOR_B }}>B</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody ref={tableRef}>
          {segments.map((s) => {
            const comparable = s.timeA > 0 && s.timeB > 0;
            const fasterA = comparable && s.timeA < s.timeB;
            const fasterB = comparable && s.timeB < s.timeA;
            const delta = s.timeA - s.timeB;
            const segmentDeltaColor = !comparable || Math.abs(delta) < 0.005 ? "var(--app-text-secondary)" : delta < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
            return (
              <TableRow key={compareSegmentKey(s.name, s.startFrac, s.endFrac)}>
                <TableCell className="whitespace-nowrap font-mono font-medium">{s.name}</TableCell>
                <TableCell className={`text-right font-mono tabular-nums ${fasterA ? FASTER_CLASS : ""}`}>{formatSectionTime(s.timeA)}</TableCell>
                <TableCell className={`text-right font-mono tabular-nums ${fasterB ? FASTER_CLASS : ""}`}>{formatSectionTime(s.timeB)}</TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  <span style={{ color: segmentDeltaColor }}>{comparable ? formatSignedSeconds(delta) : EMPTY_VALUE}</span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
