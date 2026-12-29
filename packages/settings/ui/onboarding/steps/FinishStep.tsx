import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { getWheelStyle } from "@raceiq/client-platform/settings/settings-storage";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { ToggleGroup, ToggleGroupItem } from "@raceiq/client-ui/toggle-group";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameAdapter } from "@raceiq/shared/games/types";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { Check, LoaderCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import { SiDiscord, SiGithub } from "react-icons/si";
import { DashPreview } from "../DashPreview";
import { StepFrame } from "../StepFrame";
import { GAME_GUIDES } from "./game-guides";

const NO_VALUE = "–";

function useReceivingTelemetry(): boolean {
  return useTelemetryStore((s) => s.udpPps > 0 || s.packetsPerSec > 0 || s.lastUdpAt > 0);
}

function TelemetryPreview() {
  const { speed, speedLabel } = useUnits();
  const currentSpeed = useTelemetryStore((s) => {
    const metersPerSecond = s.telemetryView?.motion.speedMps;
    return metersPerSecond === undefined ? NO_VALUE : String(Math.round(speed(metersPerSecond)));
  });
  const game = useTelemetryStore((s) => s.serverStatus?.detectedGame?.name ?? NO_VALUE);
  const packets = useTelemetryStore((s) => Math.round(s.udpPps || s.packetsPerSec));
  return (
    <DashPreview
      speed={currentSpeed}
      speedUnit={speedLabel}
      wheel={getWheelStyle()}
      facts={[[{ label: m.threshold_game_label(), value: game }, { label: m.ob_connection_packets_per_sec(), value: packets > 0 ? String(packets) : NO_VALUE }]]}
    />
  );
}

function GameMark({ game }: { game: GameAdapter }) {
  const mark = GAME_GUIDES[game.id]?.mark;
  if (!mark) return <span aria-hidden="true" className="text-app-subtext font-bold tracking-tight">{game.shortName}</span>;
  return <span aria-hidden="true" className="h-6 w-9.5 bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]" style={{ maskImage: `url(${mark})`, WebkitMaskImage: `url(${mark})` }} />;
}

function GamePicker({ games, value, onChange }: { games: readonly GameAdapter[]; value: string; onChange: (gameId: string) => void }) {
  return (
    <div className="space-y-3">
      <p className="text-app-subtext text-app-text-secondary">{m.ob_game_pick()}</p>
      <ToggleGroup aria-label={m.ob_game_setup()} value={[value]} onValueChange={([next]) => onChange(next ?? "")} className="grid w-full grid-cols-4 gap-2 @min-[640px]/onboarding:grid-cols-7">
        {games.map((game) => (
          <ToggleGroupItem key={game.id} value={game.id} aria-label={game.displayName} title={game.displayName} className="h-12 w-full min-w-0 rounded-xl bg-app-card-raised px-1 text-app-text hover:bg-app-surface-hover hover:text-app-text aria-pressed:bg-app-selected">
            <GameMark game={game} />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

function CommunityLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-2 rounded-full bg-app-selected px-4.5 text-app-subtext font-medium text-app-text outline-none transition-colors hover:bg-app-surface-hover focus-visible:ring-2 focus-visible:ring-app-accent">{children}</a>;
}

export function FinishStep() {
  const { displaySettings } = useSettings();
  const receiving = useReceivingTelemetry();
  const [pickedGame, setPickedGame] = useState("");
  const games = gameAdapters(featureFlags().gt7).filter(({ id }) => GAME_GUIDES[id]);
  const picked = receiving ? undefined : games.find(({ id }) => id === pickedGame);
  const steps = picked && GAME_GUIDES[picked.id]?.steps(displaySettings.udpPort ?? 5301);
  return (
    <StepFrame
      title={m.ob_community_title()}
      previewTitle={picked ? m.ob_game_setup() : m.ob_welcome_feature_live()}
      preview={
        <div aria-live={receiving ? "off" : "polite"}>
          {picked && steps ? (
            <>
              <h2 className="text-2xl font-semibold text-app-text">{picked.displayName}</h2>
              <ol className="mt-5 list-decimal space-y-2.5 pl-5 text-app-body text-app-text-secondary marker:text-app-text">
                {steps.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </>
          ) : <TelemetryPreview />}
        </div>
      }
    >
      <div role="status" className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-center gap-3.5">
        {receiving ? <Check aria-hidden="true" className="size-7 text-status-success" /> : <LoaderCircle aria-hidden="true" className="size-7 text-app-text motion-safe:animate-spin" />}
        <div>
          <strong className="block text-app-title font-semibold text-app-text">{receiving ? m.ob_connection_status_receiving() : m.ob_connection_status_waiting()}</strong>
          <p className="text-app-text-secondary">{receiving ? m.ob_game_connected_desc() : m.nodata_waiting_desc()}</p>
        </div>
      </div>
      {!receiving && <GamePicker games={games} value={pickedGame} onChange={setPickedGame} />}
      <div className="space-y-3.5">
        <p className="text-app-subtext text-app-text-secondary">{m.ob_community_body()}</p>
        <div className="flex flex-wrap gap-2.5">
          <CommunityLink href="https://discord.gg/ZNXKyYPumT"><SiDiscord aria-hidden="true" className="size-4.5" />{m.ob_discord()}</CommunityLink>
          <CommunityLink href="https://github.com/SpeedHQ/RaceIQ"><SiGithub aria-hidden="true" className="size-4.5" />{m.ob_github()}</CommunityLink>
        </div>
      </div>
    </StepFrame>
  );
}
