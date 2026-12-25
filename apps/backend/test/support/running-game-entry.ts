import { createInterface } from "node:readline";
import { setMirroredRunningGame } from "@raceiq/backend-core/games/running-game";
import { bootServer } from "../../src/runtime/boot";

// Replaces only the OS process scan: the runner names the running game over stdin.
await bootServer();
for await (const line of createInterface({ input: process.stdin })) {
  setMirroredRunningGame(line || null);
  console.log(`RUNNING_GAME_ACK:${line}`);
}
