import type { ServerWebSocket } from "bun";
import {
  isRadioAudioReadyMessageV1,
  RADIO_AUDIO_FORMAT_MESSAGE,
  RADIO_AUDIO_MAX_UNSENT_MS,
  RADIO_AUDIO_PACKET_BYTES,
  RADIO_AUDIO_PACKET_MS,
  type RadioAudioClient,
} from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

/** A client moving between sockets may close the old one before the new one's readiness arrives. */
const HANDOVER_GRACE_MS = 50;

interface RadioConnection {
  sendText(text: string): void;
  sendPacket(packet: Uint8Array<ArrayBuffer>): void;
  unsentMs(): number;
}

export interface RadioClient {
  readonly kind: RadioAudioClient;
  readonly connection: RadioConnection;
  ready: boolean;
}

export function unsentSocketMs(ws: Pick<ServerWebSocket<unknown>, "getBufferedAmount">): number {
  return (ws.getBufferedAmount() / RADIO_AUDIO_PACKET_BYTES) * RADIO_AUDIO_PACKET_MS;
}

/** The readiness a client reports, or null for any other message. */
export function parseReadiness(message: string | Uint8Array): boolean | null {
  if (typeof message !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(message);
    return isRadioAudioReadyMessageV1(parsed) ? parsed.ready : null;
  } catch {
    return null;
  }
}

/** Every connected audio client, direct or relayed. Exactly one ready client receives packets. */
export class RadioClients {
  /** In connection order. */
  private readonly clients = new Set<RadioClient>();
  private readonly onChange: () => void;
  private handover: ReturnType<typeof setTimeout> | undefined;
  /** Whether audio has somewhere to go, or had until a moment ago. */
  listening = false;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  connect(kind: RadioAudioClient, connection: RadioConnection): RadioClient {
    const client: RadioClient = { kind, connection, ready: false };
    this.clients.add(client);
    connection.sendText(JSON.stringify(RADIO_AUDIO_FORMAT_MESSAGE));
    return client;
  }

  setReady(client: RadioClient, ready: boolean): void {
    if (!this.clients.has(client) || client.ready === ready) return;
    client.ready = ready;
    this.readinessChanged();
  }

  disconnect(client: RadioClient): void {
    if (this.clients.delete(client) && client.ready) this.readinessChanged();
  }

  private readinessChanged(): void {
    clearTimeout(this.handover);
    if (this.active()) {
      this.listening = true;
      this.onChange();
    } else {
      this.handover = setTimeout(() => {
        this.listening = false;
        this.onChange();
      }, HANDOVER_GRACE_MS);
    }
  }

  send(packet: Uint8Array<ArrayBuffer>): void {
    const connection = this.active()?.connection;
    if (connection && connection.unsentMs() <= RADIO_AUDIO_MAX_UNSENT_MS) connection.sendPacket(packet);
  }

  private active(): RadioClient | null {
    let browser: RadioClient | null = null;
    for (const client of this.clients) {
      if (!client.ready) continue;
      if (client.kind === "desktop") return client;
      browser ??= client;
    }
    return browser;
  }
}
