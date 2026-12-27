import { createSocket } from "node:dgram";
import { setTimeout as delay } from "node:timers/promises";
import { nativeRunFrames, type NativeRun } from "../e2e/native-source";

const dryStint = { startFuel: 40, compounds: ["dry_compound", "dry_compound", "dry_compound", "dry_compound"], sourceSessionId: null, sourceStintId: null };

/** Matches the BMW M4 GT3 at Monza that `ingestAccRace` drives, with one stop on lap 8 of 10. */
export const liveMonacoPlan = {
  name: "Live Monaco plan", gameId: "acc", carId: "30", trackId: "0", pi: null, totalLaps: 10, fuelUnit: "L", notes: "",
  stints: [{ endLap: 8, ...dryStint }, { endLap: 10, ...dryStint }],
};

/** Sends a Forza run whose first frames can stand still, as in a pit box. */
export async function ingestFmFrames(port: number, run: NativeRun, stationaryFrames: number): Promise<void> {
  const socket = createSocket("udp4");
  try {
    let index = 0;
    for (const packet of nativeRunFrames(run)) {
      if (index < stationaryFrames) packet.writeFloatLE(0, 244);
      await new Promise<void>((accept, reject) => socket.send(packet, port, "127.0.0.1", (error) => error ? reject(error) : accept()));
      await delay(6);
      index++;
    }
  } finally { socket.close(); }
}
