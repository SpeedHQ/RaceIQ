import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { host, m } from "@raceiq/sessions-page/test-support/host";

mock.module("@tanstack/react-router", () => ({
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useLocation: () => ({ pathname: "/", search: {}, hash: "" }),
  Link: ({ children }: { children?: unknown }) => <a>{children as never}</a>,
}));
const { SessionList } = await import("@raceiq/sessions-page/ui/SessionList");
const { SessionsPageProvider } = await import("@raceiq/sessions-page/ui/host");

const renderingHost = {
  ...host,
  Table: ({ children }) => <table>{children}</table>,
  TableHeader: ({ children }) => <thead>{children}</thead>,
  TableBody: ({ children }) => <tbody>{children}</tbody>,
  TableRow: ({ children }) => <tr>{children}</tr>,
  TableCell: ({ children }) => <td>{children}</td>,
  TableHead: ({ children }) => <th>{children}</th>,
  SortableTableHead: ({ children }) => <th>{children}</th>,
  useLiveCaptureLifecycle: () => null,
  getLocale: () => "en",
  formatLapTime: String,
  bestSectorLapIds: () => [],
} satisfies typeof host;

const processing = { state: "ready", stage: null, error: null } as const;
const createdAt = "2026-11-11T12:00:00Z";
const lap: LapMeta = {
  id: 10, sessionId: 1, lapNumber: 1, lapTime: 90, isValid: true,
  classification: "in_lap", createdAt, carId: "car", trackId: "track", processing,
};
const noop = () => undefined;

function render(gameId: GameId, sessionType?: string) {
  const session: SessionMeta = { id: 1, createdAt, carId: "car", trackId: "track", processing, sessionType };
  const view = (
    <SessionList
      rows={[{ kind: "session", session }]} lapsBySession={new Map([[session.id, [lap]]])} records={new Map()} names={{ trackNames: {}, carNames: {} }}
      isLoading={false} sessionsError={false} gameId={gameId} empty={{ message: "Empty", clearFilters: null }}
      sortKey="date" sortDir="asc" toggleSort={noop} expandedSessions={new Set([session.id])} toggleExpand={noop}
      selectedSessions={new Set()} setSelectedSessions={noop} toggleSessionSelection={noop} setSelectedLaps={noop}
      lapTable={{ sectorCount: 3, lapSortKey: "lap", lapSortDir: "asc", toggleLapSort: noop, selectedLaps: new Set(), toggleLapSelection: noop, refreshProcessingStatus: noop }}
      saveSessionNotes={noop} analyseSession={noop}
    />
  );
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <SessionsPageProvider host={renderingHost}>{view}</SessionsPageProvider>
    </QueryClientProvider>,
  );
}

describe.each(KNOWN_GAME_IDS)("Sessions list for %s", (gameId) => {
  test.each([
    ["known", "qualifying", "qualifying", m.sessions_event_qualifying()],
    ["missing", undefined, "other", m.sessions_event_session()],
    ["unknown", "unknown", "other", m.sessions_event_session()],
  ] as const)("renders %s session types and the lap table", (_scenario, type, kind, label) => {
    const markup = render(gameId, type);
    expect(markup).toContain(`data-kind="${kind}"`);
    expect(markup).toContain(`<i></i>${label}</span>`);
    expect(markup).toContain(m.sessions_lap_classification_in_lap());
    expect([...markup.matchAll(/<th>(.*?)<\/th>/g)].map((match) => match[1])).toEqual([
      "", m.label_lap(), m.label_time(), m.sessions_col_gap(), "S1", "S2", "S3", m.sessions_col_lap_type(), "",
    ]);
  });
});
