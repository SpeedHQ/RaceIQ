import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";

interface GameGuide {
  /** Logo in the app's public folder; without one the short name is shown. */
  mark?: string;
  steps: (udpPort: number) => string[];
}

export const GAME_GUIDES: Partial<Record<GameId, GameGuide>> = {
  "fm-2023": {
    mark: "/forza-mark.svg",
    steps: (udpPort) => [
      m.setupguide_forza_step1(),
      m.setupguide_forza_step2(),
      m.setupguide_forza_step3(),
      m.setupguide_data_out_on(),
      `${m.setupguide_data_out_ip_address()} ${m.setupguide_local_pc_note()}`,
      `${m.setupguide_data_out_port()} ${udpPort}`,
      m.setupguide_data_out_packet_format(),
    ],
  },
  "f1-2025": {
    mark: "/f1-logo.svg",
    steps: (udpPort) => [
      m.setupguide_f1_step1(),
      m.setupguide_f1_step2(),
      m.setupguide_udp_telemetry_on(),
      m.setupguide_udp_broadcast_off(),
      `${m.setupguide_udp_ip()} ${m.setupguide_local_pc_note()}`,
      `${m.setupguide_udp_port()} ${udpPort}`,
      m.setupguide_udp_send_rate(),
      m.setupguide_udp_format(),
    ],
  },
  acc: {
    mark: "/acc-mark.svg",
    steps: () => [
      `${m.setupguide_acc_step1_prefix()} ${m.setupguide_acc_shared_memory()} ${m.setupguide_acc_step1_suffix()}`,
      `${m.setupguide_acc_step2_prefix()} ${m.setupguide_acc_same_pc()} ${m.setupguide_acc_step2_suffix()}`,
      `${m.setupguide_acc_step3_prefix()} ${m.setupguide_acc_practice_session()} ${m.setupguide_acc_step3_suffix()}`,
    ],
  },
  "ac-evo": { mark: "/acevo-mark.svg", steps: () => [m.ob_guide_same_pc(), m.ob_guide_automatic()] },
  iracing: { steps: () => [m.nodata_iracing_step_start(), m.nodata_iracing_step_enter(), m.nodata_iracing_step_sdk()] },
  lmu: { mark: "/lmu-logo.svg", steps: () => [m.ob_guide_same_pc(), m.ob_guide_lmu_plugins(), m.ob_guide_automatic()] },
  ams2: { steps: () => [m.setupguide_ams2_same_pc(), m.setupguide_ams2_shared_memory(), m.setupguide_ams2_driving()] },
};
