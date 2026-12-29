import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { expect, fn } from "storybook/test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { getLocale, overwriteGetLocale } from "@raceiq/client-platform/runtime";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { ResolvedTrackGuide } from "@raceiq/shared/racing/tracks/guide/types";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { TrackDetail } from "@raceiq/tracks-catalogue/ui";

const GAME_ID = "fm-2023";
const APP_LOCALE = "de";

const track: TrackInfo = {
  id: "110",
  name: "Brands Hatch",
  location: "Fawkham",
  country: "GB",
  variant: "Grand Prix Circuit",
  lengthKm: 3.9,
  hasOutline: false,
  createdAt: null,
  cornerCount: 9,
};

const germanGuide: ResolvedTrackGuide = {
  id: "brands-hatch",
  locale: "de",
  character: "Kompakte britische Strecke mit 3,9 km Länge, dramatischen Höhenunterschieden, blinden Kuppen und der legendären Paddock Hill Bend.",
  corners: [
    {
      label: "Paddock Hill Bend (1)",
      numbers: [1],
      priority: true,
      type: "schnelle Rechtskurve bergab (T1)",
      technique: "Brems nach dem 'Zwei'-Schild, während du leicht einlenkst. Später Scheitelpunkt, lass das Auto zum Ausgang hinaustreiben",
      trap: "Zu spätes Bremsen in die blinde Bergabpassage; Untersteuern ins Kiesbett",
    },
    {
      label: "Druids (2)",
      numbers: [2],
      priority: false,
      type: "langsame Haarnadel bergauf (T2)",
      technique: "Brems hart bergauf, 1. oder 2. Gang. Später Scheitelpunkt, am Ausgang progressiv ans Gas",
      trap: "Blockierende Vorderräder bei der Anfahrt bergauf",
    },
  ],
};

const englishGuide: ResolvedTrackGuide = {
  id: "brands-hatch",
  locale: "en",
  character: "Compact 3.9km British circuit with dramatic elevation changes, blind crests, and the iconic Paddock Hill Bend.",
  corners: [
    {
      label: "Paddock Hill Bend (1)",
      numbers: [1],
      priority: true,
      type: "fast downhill right (T1)",
      technique: "Brake after the 'two' board while slightly turning in. Late apex, let car drift to exit",
      trap: "Braking too late into the blind downhill; understeer into the gravel",
    },
    {
      label: "Druids (2)",
      numbers: [2],
      priority: false,
      type: "slow uphill hairpin (T2)",
      technique: "Hard braking uphill, 1st or 2nd gear. Late apex, progressive throttle on exit",
      trap: "Locking fronts on the uphill approach",
    },
  ],
};

/** Every query is answered from the cache, so the page sends no request. */
function answeredQueries(guide: ResolvedTrackGuide): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  client.setQueryData([...queryKeys.trackSectors(track.id), GAME_ID], { segments: [], totalDist: 3900, source: "shared" });
  client.setQueryData([...queryKeys.trackSectorBoundaries(track.id), GAME_ID], { s1End: 0.3, s2End: 0.6 });
  client.setQueryData(["track-laps", track.id, GAME_ID], []);
  client.setQueryData(["track-guide", track.id, GAME_ID, APP_LOCALE], guide);
  return client;
}

function GermanTrackInfo({ guide }: { guide: ResolvedTrackGuide }) {
  const [client] = useState(() => answeredQueries(guide));
  return (
    <QueryClientProvider client={client}>
      <GameRouteProvider value={GAME_ID}>
        <main className="@container/workspace h-screen bg-app-bg text-app-text">
          <TrackDetail track={track} tab="info" layouts={[track]} onBack={fn()} onTabChange={fn()} onLayoutChange={fn()} SetupSettingsPanel={() => null} />
        </main>
      </GameRouteProvider>
    </QueryClientProvider>
  );
}

const meta = {
  component: GermanTrackInfo,
  parameters: { layout: "fullscreen" },
  beforeEach: () => {
    const previous = getLocale;
    overwriteGetLocale(() => APP_LOCALE);
    return () => overwriteGetLocale(previous);
  },
} satisfies Meta<typeof GermanTrackInfo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The app and the guide are in German; corner names stay in English. */
export const Translated: Story = {
  args: { guide: germanGuide },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(germanGuide.character)).toHaveAttribute("lang", "de");
    await expect(canvas.getByText("Druids (2)")).toHaveAttribute("lang", "en");
  },
};

/** The longer German text wraps on a phone. */
export const TranslatedOnPhone: Story = {
  args: { guide: germanGuide },
  globals: { viewport: { value: "iphone14", isRotated: false } },
};

/** The app is in German but the guide has no translation, so the whole guide is in English. */
export const EnglishFallback: Story = {
  args: { guide: englishGuide },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(englishGuide.character)).toHaveAttribute("lang", "en");
  },
};
