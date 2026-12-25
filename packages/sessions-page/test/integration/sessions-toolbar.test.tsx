import { afterAll, describe, expect, mock, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import * as router from "@tanstack/react-router";
import * as buttonModule from "@raceiq/client-ui/button";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";

mock.module("@tanstack/react-router", () => ({
  ...router,
  Link: () => null,
  useNavigate: () => () => undefined,
  useLocation: () => ({ state: {} }),
  useSearch: () => ({}),
}));

type CapturedButtonProps = ComponentProps<typeof buttonModule.Button>;
const capturedButtons: CapturedButtonProps[] = [];
const realButtonModule = { ...buttonModule };
mock.module("@raceiq/client-ui/button", () => ({
  ...realButtonModule,
  Button: (props: CapturedButtonProps) => {
    capturedButtons.push(props);
    return <button disabled={props.disabled}>{props.children}</button>;
  },
}));
afterAll(() => {
  mock.module("@raceiq/client-ui/button", () => realButtonModule);
});

// Load after mocking the router so the unit test needs no application router.
const { SessionLapTable, SessionToolbar } = await import("@raceiq/sessions-page/ui");

const session: SessionMeta = { id: 1, trackId: "10", carId: "20", createdAt: "", processing: { state: "ready", stage: null, error: null } };
const sessions = [session];
const lap: LapMeta = { id: 101, sessionId: 1, lapNumber: 1, lapTime: 90, isValid: true, classification: null, createdAt: "", carId: "", trackId: "", processing: { state: "ready", stage: null, error: null } };
const secondLap: LapMeta = { id: 102, sessionId: 1, lapNumber: 2, lapTime: 90, isValid: true, classification: null, createdAt: "", carId: "", trackId: "", processing: { state: "ready", stage: null, error: null } };

type ToolbarOverrides = Partial<Pick<ComponentProps<typeof SessionToolbar>, "exporting" | "runExport">>;

function toolbar(selectedLaps: Set<number>, allLaps: LapMeta[] = [lap], toolbarSessions: SessionMeta[] = sessions, overrides: ToolbarOverrides = {}) {
  capturedButtons.length = 0;
  return renderToStaticMarkup(
    createElement(SessionToolbar, {
      sessions: toolbarSessions,
      allLaps,
      trackNames: {},
      count: 1,
      view: "events",
      setView: () => undefined,
      showEmpty: false,
      setShowEmpty: () => undefined,
      isLoading: false,
      sessionsError: false,
      tab: "mine",
      setTab: () => undefined,
      favoriteOnly: false,
      setFavoriteOnly: () => undefined,
      activity: null,
      setActivity: () => undefined,
      search: "",
      setSearch: () => undefined,
      selectedSessions: new Set(),
      selectedLaps,
      clearSelection: () => undefined,
      exporting: overrides.exporting ?? false,
      runExport: overrides.runExport ?? (() => undefined),
      setImportOpen: () => undefined,
      openCleanup: () => undefined,
      confirmDelete: false,
      setConfirmDelete: () => undefined,
      deleteSelected: () => undefined,
      isDeleting: false,
      deleteError: null,
      selectAll: null,
    }),
  );
}

function capturedExportButton(): CapturedButtonProps | undefined {
  return capturedButtons.find(({ children }) => children === m.label_export() || children === m.common_loading());
}

describe("Sessions toolbar controls", () => {

  test("exports every selected lap id", () => {
    let selection: { lapIds?: number[]; sessionIds?: number[] } | undefined;
    toolbar(new Set([secondLap.id, lap.id]), [lap, secondLap], sessions, {
      runExport: (value) => {
        selection = value;
      },
    });

    capturedExportButton()?.onClick?.({} as never);

    expect(selection?.lapIds?.toSorted((a, b) => a - b)).toEqual([lap.id, secondLap.id]);
  });

  test("disables Export and shows loading while exporting", () => {
    const markup = toolbar(new Set([lap.id]), [lap], sessions, { exporting: true });

    expect(capturedExportButton()?.disabled).toBe(true);
    expect(markup).toContain(m.common_loading());
  });

  test("keeps legacy exports enabled when readiness metadata is absent", () => {
    toolbar(new Set([lap.id]), [{ ...lap, source: null, standaloneCaptureReady: undefined }]);

    expect(capturedExportButton()?.disabled).toBeFalsy();
  });

  test("explains and disables export when capture is explicitly unavailable", () => {
    const markup = toolbar(new Set([lap.id]), [{ ...lap, source: null, standaloneCaptureReady: false }]);

    expect(capturedExportButton()?.disabled).toBe(true);
    expect(markup).toContain(m.sessions_export_capture_not_ready());
  });


  test("hides the selection bar while nothing is selected", () => {
    toolbar(new Set(), [lap, secondLap]);
    expect(capturedButtons.some(({ children }) => children === m.sessions_compare_laps())).toBe(false);
  });

  test.each([{ ids: [lap.id] }, { ids: [lap.id, secondLap.id, 103] }])("keeps Compare visible but disabled for selection %j", ({ ids }) => {
    toolbar(new Set(ids), [lap, secondLap]);
    expect(capturedButtons.find(({ children }) => children === m.sessions_compare_laps())?.disabled).toBe(true);
  });

  test("enables Compare for exactly two compatible laps", () => {
    toolbar(new Set([lap.id, secondLap.id]), [lap, secondLap]);
    expect(capturedButtons.find(({ children }) => children === m.sessions_compare_laps())?.disabled).toBe(false);
  });
});

test("AMS2 race shows unavailable cooldown timing and preserves equal measured durations", () => {
  const race: SessionMeta = { ...session, gameId: "ams2", sessionType: "race" };
  const markup = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
        <SessionLapTable session={race} laps={[
          { ...lap, isValid: false, invalidReason: "game-invalidated" },
          { ...secondLap, isValid: false, invalidReason: "incomplete" },
          { ...lap, id: 103, lapNumber: 3, isValid: false, invalidReason: "incomplete" },
          { ...lap, id: 104, lapNumber: 4, lapTime: 91, isValid: false, invalidReason: "incomplete" },
          { ...lap, id: 105, lapNumber: 5, lapTime: 0, isValid: false, invalidReason: "incomplete", classification: "in_lap" },
        ]} sectorCount={0} lapSortKey="lap" lapSortDir="asc" toggleLapSort={() => {}}
          selectedLaps={new Set()} toggleLapSelection={() => {}} refreshProcessingStatus={() => {}} />
    </QueryClientProvider>,
  );
  expect(markup.split(formatLapTime(90))).toHaveLength(4);
  expect(markup).toContain(formatLapTime(91));
  expect(markup).not.toContain(formatLapTime(0));
});
