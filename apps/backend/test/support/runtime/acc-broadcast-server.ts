import dgram from "node:dgram";
import { once } from "node:events";

const CONNECTION_ID = 42;
const NO_LAP_TIME = 0x7fffffff;
const RACE = 10;
const RUNNING_PHASE = 5;
const TICK_MS = 100;

export const METRES_PER_TICK = 10;
export const PLAYER_CAR = 1053;
export const RIVAL_CAR = 1054;
export const RIVAL_LEAD_M = 8;

/** `kmh` belongs to the car, so a row that joins one car's name to another car's update shows the wrong speed. */
interface BroadcastCar {
  carIndex: number;
  carModel: number;
  lastName: string;
  kmh: number;
}

export const PLAYER: BroadcastCar = { carIndex: PLAYER_CAR, carModel: 34, lastName: "Player", kmh: 144 };
export const RIVAL: BroadcastCar = { carIndex: RIVAL_CAR, carModel: 59, lastName: "Rival", kmh: 150 };

function realtimeUpdate(sessionIndex: number, sessionTimeMs: number): Buffer {
  const datagram = Buffer.alloc(48);
  datagram[0] = 2;
  datagram.writeUInt16LE(sessionIndex, 3);
  datagram[5] = RACE;
  datagram[6] = RUNNING_PHASE;
  datagram.writeFloatLE(sessionTimeMs, 7);
  datagram.writeInt32LE(PLAYER_CAR, 15);
  datagram.writeInt32LE(NO_LAP_TIME, 35);
  return datagram;
}

/** The lap count carries the tick, so each row shows which update it came from. */
function realtimeCarUpdate({ carIndex, kmh }: BroadcastCar, position: number, tick: number): Buffer {
  const datagram = Buffer.alloc(77);
  datagram[0] = 3;
  datagram.writeUInt16LE(carIndex, 1);
  datagram[5] = 1;
  datagram[6] = 4;
  datagram.writeFloatLE(tick * METRES_PER_TICK + (carIndex === RIVAL_CAR ? RIVAL_LEAD_M : 0), 7);
  datagram[19] = 1;
  datagram.writeUInt16LE(kmh, 20);
  datagram.writeUInt16LE(position, 22);
  datagram.writeUInt16LE(tick, 32);
  for (const [offset, lapTimeMs] of [[38, 90_000 + position], [51, 91_000 + position], [64, 30_000]] as const) {
    datagram.writeInt32LE(lapTimeMs, offset);
    datagram.writeUInt16LE(carIndex, offset + 4);
  }
  return datagram;
}

function entryList(cars: readonly BroadcastCar[]): Buffer {
  const datagram = Buffer.alloc(7 + cars.length * 2);
  datagram[0] = 4;
  datagram.writeInt32LE(CONNECTION_ID, 1);
  datagram.writeUInt16LE(cars.length, 5);
  cars.forEach(({ carIndex }, index) => datagram.writeUInt16LE(carIndex, 7 + index * 2));
  return datagram;
}

function entryListCar({ carIndex, carModel, lastName }: BroadcastCar): Buffer {
  const datagram = Buffer.alloc(24 + lastName.length);
  datagram[0] = 6;
  datagram.writeUInt16LE(carIndex, 1);
  datagram[3] = carModel;
  datagram.writeInt32LE(carIndex, 6);
  datagram[14] = 1;
  datagram.writeUInt16LE(lastName.length, 17);
  datagram.write(lastName, 19);
  return datagram;
}

/** Stands in for the ACC Broadcasting server. Tests change its fields while it runs. */
class AccBroadcastServer {
  accepting = true;
  /** While false the server neither answers nor sends, like a game that has stopped. */
  responding = true;
  acceptedConnections = 0;
  unregisteredConnections = 0;
  entryListRequests = 0;
  private cars: readonly BroadcastCar[] = [PLAYER, RIVAL];
  private sessionIndex = 3;
  private sessionTimeMs = 0;
  private tick = 0;
  private client: dgram.RemoteInfo | null = null;
  private readonly registeredPorts = new Set<number>();
  private readonly socket = dgram.createSocket("udp4");
  private ticker: ReturnType<typeof setInterval> | undefined;

  get port(): number {
    return this.socket.address().port;
  }

  get openConnections(): number {
    return this.registeredPorts.size;
  }

  async listen(): Promise<void> {
    this.socket.on("message", (message, sender) => { if (this.responding) this.answer(message, sender); });
    // Windows reports a client that closed its socket as an error on this one.
    this.socket.on("error", () => {});
    this.socket.bind(0, "127.0.0.1");
    await once(this.socket, "listening");
    this.ticker = setInterval(() => { if (this.responding) this.sendUpdates(); }, TICK_MS);
  }

  close(): void {
    clearInterval(this.ticker);
    this.socket.close();
  }

  /** Changes the entry list during a session, which ACC announces by itself. */
  replaceCars(cars: readonly BroadcastCar[]): void {
    this.cars = cars;
    this.sendEntryList();
  }

  /** Starts a session with other cars, or restarts the current one, then delivers updates that were still on their way. */
  startSession(cars: readonly BroadcastCar[], { restart }: { restart: boolean }): void {
    const late = this.cars.map((car, index) => realtimeCarUpdate(car, index + 1, this.tick));
    this.cars = cars;
    this.sessionTimeMs = 0;
    if (!restart) this.sessionIndex++;
    this.send(realtimeUpdate(this.sessionIndex, this.sessionTimeMs));
    for (const datagram of late) this.send(datagram);
  }

  private answer(message: Buffer, sender: dgram.RemoteInfo): void {
    if (message[0] === 1) {
      this.client = sender;
      this.send(Buffer.from([1, CONNECTION_ID, 0, 0, 0, this.accepting ? 1 : 0, 0, 0, 0]));
      if (!this.accepting || this.registeredPorts.has(sender.port)) return;
      this.registeredPorts.add(sender.port);
      this.acceptedConnections++;
      return;
    }
    if (message.readInt32LE(1) !== CONNECTION_ID) return;
    if (message[0] === 9 && this.registeredPorts.delete(sender.port)) this.unregisteredConnections++;
    if (message[0] === 10) {
      this.entryListRequests++;
      this.sendEntryList();
    }
  }

  private sendUpdates(): void {
    this.tick++;
    this.sessionTimeMs += TICK_MS;
    this.send(realtimeUpdate(this.sessionIndex, this.sessionTimeMs));
    this.cars.forEach((car, index) => this.send(realtimeCarUpdate(car, index + 1, this.tick)));
  }

  private sendEntryList(): void {
    this.send(entryList(this.cars));
    for (const car of this.cars) this.send(entryListCar(car));
  }

  private send(datagram: Buffer): void {
    if (this.client) this.socket.send(datagram, this.client.port, this.client.address);
  }
}

/** Runs `use` while a local server answers the ACC Broadcasting protocol at the address in the environment. */
export async function withBroadcastServer<T>(use: (server: AccBroadcastServer) => Promise<T>): Promise<T> {
  const server = new AccBroadcastServer();
  await server.listen();
  const { ACC_BROADCAST_HOST: previousHost, ACC_BROADCAST_PORT: previousPort } = process.env;
  process.env.ACC_BROADCAST_HOST = "127.0.0.1";
  process.env.ACC_BROADCAST_PORT = String(server.port);
  try {
    return await use(server);
  } finally {
    if (previousHost === undefined) delete process.env.ACC_BROADCAST_HOST;
    else process.env.ACC_BROADCAST_HOST = previousHost;
    if (previousPort === undefined) delete process.env.ACC_BROADCAST_PORT;
    else process.env.ACC_BROADCAST_PORT = previousPort;
    server.close();
  }
}
