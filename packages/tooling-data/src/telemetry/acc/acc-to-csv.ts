import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { parseAccBuffers } from "@raceiq/game-acc/parser";
import { readWString } from "@raceiq/game-acc/utils";
import { STATIC } from "@raceiq/capture-formats/acc/structs";
import { getAccCarByModel } from "@raceiq/game-acc-metadata/racing/cars/acc"
import { getAccTrackByName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc"
import { createWriteStream } from "node:fs";

const binPath = process.argv[2] || "packages/test-fixtures/artifacts/sessions/acc-2026-04-09T18-56-49-633Z.bin";

async function main() {
  try {
    const frames = readKunosFrames("acc", binPath);
    console.log(`Read ${frames.length} frames`);

    let carId = 0;
    let trackId = 0;
    const packets = [];

    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (carId === 0 || trackId === 0) {
        const cm = readWString(frame.staticData, STATIC.carModel.offset, STATIC.carModel.size);
        const tn = readWString(frame.staticData, STATIC.track.offset, STATIC.track.size);
        if (cm) carId = getAccCarByModel(cm)?.id ?? 0;
        if (tn) trackId = getAccTrackByName(tn)?.id ?? 0;
      }

      const packet = parseAccBuffers(frame.physics, frame.graphics, frame.staticData, {
        carId: carId === 0 ? "" : String(carId),
        trackId: trackId === 0 ? "" : String(trackId),
      });

      if (packet) {
        packets.push({
          frameIndex: i,
          lapNumber: packet.LapNumber,
          speed: packet.Speed,
          lapTime: packet.CurrentLap,
          posX: packet.PositionX,
          posZ: packet.PositionZ,
          throttle: packet.Accel,
          brake: packet.Brake,
        });
      }
    }

    // Write CSV
    const csvPath = binPath.replace(".bin", ".csv");
    const ws = createWriteStream(csvPath);

    ws.write("frameIndex,lapNumber,speed,lapTime,posX,posZ,throttle,brake\n");
    for (const p of packets) {
      ws.write(
        `${p.frameIndex},${p.lapNumber},${p.speed.toFixed(2)},${(p.lapTime ?? 0).toFixed(3)},${p.posX.toFixed(1)},${p.posZ.toFixed(1)},${p.throttle},${p.brake}\n`
      );
    }

    ws.end();

    // Print first lap speeds
    const lap0 = packets.filter((p) => p.lapNumber === 0);
    console.log(`\nLap 0: ${lap0.length} packets`);
    console.log("First 10 packets:");
    lap0.slice(0, 10).forEach((p) => {
      console.log(
        `  Frame ${p.frameIndex}: speed=${p.speed.toFixed(2)}, lapTime=${p.lapTime.toFixed(3)}, throttle=${p.throttle}`
      );
    });

    console.log(`\nCSV written to: ${csvPath}`);
  } catch (e) {
    console.error("Error:", e);
    process.exit(1);
  }
}

main();
