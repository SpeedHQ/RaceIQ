import { BufferedKunosMemoryReader } from "../packages/game-kunos/src/buffered-memory-reader";
import { GRAPHICS_EVO, PHYSICS, STATIC_EVO, SESSION_STATE } from "../packages/capture-formats/src/ac-evo/structs";
import { readCString } from "../packages/game-ac-evo/src/utils";
const r = new BufferedKunosMemoryReader({ physicsName: "Local\\acevo_pmf_physics", graphicsName: "Local\\acevo_pmf_graphics", staticName: "Local\\acevo_pmf_static", physicsSize: PHYSICS.SIZE, graphicsSize: GRAPHICS_EVO.MAPPED_SIZE, staticSize: STATIC_EVO.SIZE, sessionIdOffset: null, logPrefix: "probe" });
r.start(); await Bun.sleep(1000);
const G = GRAPHICS_EVO as any, base = G.session_state_base.offset;
let last = "";
while (true) {
  const l = r.getLatestBuffers(); if (!l.graphics || !l.staticData) { await Bun.sleep(500); continue; } const b = { graphics: l.graphics, staticData: l.staticData };
  const s = b.staticData, g = b.graphics;
  const v = {
    session: s.readInt32LE(STATIC_EVO.session.offset), name: readCString(s, STATIC_EVO.session_name.offset, 33), sid: s.readInt32LE(STATIC_EVO.session_id.offset), eid: s.readInt32LE(STATIC_EVO.event_id.offset), nsess: s.readInt32LE(STATIC_EVO.number_of_sessions.offset), timed: s.readUInt8(STATIC_EVO.is_timed_race.offset),
    phase: readCString(g, base + SESSION_STATE.phase_name, 33), totalLap: g.readInt32LE(base + SESSION_STATE.total_lap), curLap: g.readInt32LE(base + SESSION_STATE.current_lap),
    lightsOn: g.readInt32LE(base + SESSION_STATE.lights_on), lightsMode: g.readInt32LE(base + SESSION_STATE.lights_mode), endFlag: g.readInt32LE(base + SESSION_STATE.end_session_flag),
    waitTime: readCString(g, base + SESSION_STATE.wait_time, 15), nextSess: readCString(g, base + SESSION_STATE.time_to_next_session, 15).length > 0,
    uiDrive: g.readUInt8(base + SESSION_STATE.ui_enable_drive), uiSetup: g.readUInt8(base + SESSION_STATE.ui_enable_setup), waiting: g.readUInt8(base + SESSION_STATE.show_waiting_for_players),
    totalLapCount: g.readInt32LE(G.total_lap_count.offset), lastLap: g.readUInt8(G.is_last_lap.offset),
  };
  const k = JSON.stringify(v);
  if (k !== last) { console.log(new Date().toISOString(), k); last = k; }
  await Bun.sleep(100);
}
