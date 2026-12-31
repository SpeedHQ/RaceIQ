import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { m } from "@raceiq/client-platform/messages";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import type { ReplaySession, SpectateController } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { fieldAxis, fieldCursor, lapFraction, ReplayFieldView, type LapFraction } from "./replay-field";
import { selectFieldLaps } from "./replay-field-laps";
import { createReplayFieldStore, type ReplayFieldCursor, type ReplayFieldStatus, type ReplayFieldStore, type ReplayWindowLoader } from "./replay-field-store";
import { spectateSamplePosition } from "./spectate-replay";
import { useSceneMode } from "./useSceneMode";

/** 98 more laps, A and B: the 100 cars a replay shows at most. */
const FIELD_CHOICES = ["off", "10", "25", "50", "98"] as const;
type FieldChoice = (typeof FIELD_CHOICES)[number];

export interface ReplayField {
  choice: FieldChoice;
  setChoice: (choice: FieldChoice) => void;
  /** False when the game records no world position to place cars at. */
  supported: boolean;
  store: ReplayFieldStore | null;
  fraction: LapFraction | null;
}

const loadReplayWindow: ReplayWindowLoader = async (request, signal) => {
  const response = await client.api.laps["replay-window"].$post({ json: request }, { init: { signal } });
  if (!response.ok) throw await errorFromResponse(response);
  return response.json();
};

/** Owns the extra laps of one comparison replay: which laps, their loaded windows, and the cursor that drives loading. */
export function useReplayField({ pair, controller, lapA, lapBId, active }: {
  pair: ReplaySession | null;
  controller: SpectateController | null;
  lapA: LapMeta;
  lapBId: number | null;
  active: boolean;
}): ReplayField {
  const [choice, setChoice] = useSceneMode<FieldChoice>("spectate-field-laps", "off", FIELD_CHOICES);
  const samples = pair?.a.samples;
  // Placed samples come from a fitted or geographic scene frame that the other laps' recordings do not share.
  const supported = useMemo(() => !samples || samples.some((sample) => sample.scenePose === undefined && spectateSamplePosition(sample) !== null), [samples]);
  const enabled = active && choice !== "off" && supported && pair !== null && controller !== null;
  const { data: laps } = useLaps({ enabled });
  const lapKey = useMemo(() => enabled && laps ? selectFieldLaps(laps, lapA, lapBId, Number(choice)).join(",") : null, [enabled, laps, lapA, lapBId, choice]);
  const fraction = useMemo(() => enabled && pair ? lapFraction(pair.a) : null, [enabled, pair]);
  const [store, setStore] = useState<ReplayFieldStore | null>(null);
  const gameId = pair?.gameId;
  useEffect(() => {
    if (lapKey === null) return;
    const next = createReplayFieldStore({
      lapIds: lapKey ? lapKey.split(",").map(Number) : [],
      heldPoses: gameId === "f1-2025",
      load: loadReplayWindow,
    });
    setStore(next);
    return () => {
      next.dispose();
      setStore(null);
    };
  }, [lapKey, gameId]);
  useEffect(() => {
    if (!store || !controller) return;
    const cursor: ReplayFieldCursor = { axis: "time", value: 0, speed: 1, duration: 0, continuous: false };
    let seekGeneration = -1;
    const drive = () => {
      const snapshot = controller.getSnapshot();
      // Load where a seek lands, not the laps it sweeps past.
      const time = snapshot.seeking ? controller.getPlaybackUpdate().transition?.to ?? snapshot.time : snapshot.time;
      cursor.axis = fieldAxis(snapshot, fraction);
      cursor.value = fieldCursor(cursor.axis, time, fraction);
      cursor.speed = snapshot.speed;
      cursor.duration = snapshot.duration;
      cursor.continuous = snapshot.playing && !snapshot.seeking && snapshot.seekGeneration === seekGeneration;
      seekGeneration = snapshot.seekGeneration;
      store.update(cursor);
    };
    drive();
    return controller.subscribe(drive);
  }, [store, controller, fraction]);
  return { choice, setChoice, supported, store, fraction };
}

const IDLE_STATUS: ReplayFieldStatus = { added: null, unavailable: 0, failed: false };
const subscribeIdle = () => () => {};
const readIdle = () => IDLE_STATUS;

function FieldLoadStatus({ status, added }: { status: ReplayFieldStatus; added: number | null }) {
  if (status.failed) return <span className="text-status-danger">{m.spectate_field_failed()}</span>;
  if (added === null) return m.common_loading();
  return (
    <>
      <span>{m.spectate_field_added({ count: added })}</span>
      {status.unavailable > 0 && <span className="text-status-unavailable">{m.spectate_field_unavailable({ count: status.unavailable })}</span>}
    </>
  );
}

export function ReplayFieldControl({ field }: { field: ReplayField }) {
  const { choice, setChoice, supported, store } = field;
  const status = useSyncExternalStore(store?.subscribe ?? subscribeIdle, store?.getStatus ?? readIdle, readIdle);
  const statusId = useId();
  const shown = supported && choice !== "off";
  const added = store && !store.lapIds.length ? 0 : status.added;
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-app-text-secondary"
      data-replay-field={shown ? choice : "off"}
      data-field-added={shown ? added ?? "" : ""}
      data-field-unavailable={shown ? status.unavailable : ""}
    >
      <label className="flex items-center gap-2">
        {m.spectate_field_laps()}
        <select
          className="min-h-11 rounded-sm border border-app-border-input bg-app-surface px-1.5 py-1 text-base text-app-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:text-app-label"
          aria-label={m.spectate_field_laps()}
          disabled={!supported}
          aria-describedby={statusId}
          value={supported ? choice : "off"}
          onChange={(event) => setChoice(FIELD_CHOICES.find((option) => option === event.currentTarget.value) ?? "off")}
        >
          {FIELD_CHOICES.map((option) => <option key={option} value={option}>{option === "off" ? m.common_off() : option}</option>)}
        </select>
      </label>
      <span id={statusId} role="status" className="flex flex-wrap gap-x-2 tabular-nums">
        {supported ? shown && <FieldLoadStatus status={status} added={added} /> : m.spectate_field_no_positions()}
      </span>
      {shown && status.failed && store && (
        <button
          type="button"
          onClick={store.retry}
          className="min-h-11 rounded-sm border border-app-border-input px-2 text-app-text hover:text-app-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:min-h-0 sm:py-1"
        >
          {m.spectate_retry()}
        </button>
      )}
    </div>
  );
}

/** Moves its dots directly from the replay clock; React only creates them. */
export function ReplayFieldDots({ store, fraction, controller, project }: {
  store: ReplayFieldStore;
  fraction: LapFraction | null;
  controller: SpectateController;
  project: (point: { x: number; z: number }) => { x: number; y: number };
}) {
  const layer = useRef<SVGGElement>(null);
  // Outlives a change of the laps being compared, so cars waiting for data keep their last position.
  const held = useRef<{ store: ReplayFieldStore; view: ReplayFieldView; drawn: Uint8Array } | null>(null);
  useLayoutEffect(() => {
    const dots = layer.current?.children as HTMLCollectionOf<SVGCircleElement> | undefined;
    if (!dots) return;
    if (held.current?.store !== store) {
      held.current = { store, view: new ReplayFieldView(store.lapIds.length), drawn: new Uint8Array(store.lapIds.length) };
      for (const dot of dots) dot.style.display = "none";
    }
    const { view, drawn } = held.current;
    const origin = project({ x: 0, z: 0 });
    const scale = project({ x: 1, z: 0 }).x - origin.x;
    const draw = () => {
      const snapshot = controller.getSnapshot();
      const axis = fieldAxis(snapshot, fraction);
      view.read(store.getWindows(), axis, fieldCursor(axis, snapshot.time, fraction));
      for (let lap = 0; lap < drawn.length; lap++) {
        const dot = dots[lap]!, visible = view.visible[lap]!;
        if (visible) {
          dot.cx.baseVal.value = origin.x + view.poses[lap * 4]! * scale;
          dot.cy.baseVal.value = origin.y + view.poses[lap * 4 + 2]! * scale;
        }
        if (drawn[lap] === visible) continue;
        drawn[lap] = visible;
        dot.style.display = visible ? "" : "none";
      }
    };
    draw();
    const stopController = controller.subscribe(draw), stopStore = store.subscribe(draw);
    return () => {
      stopController();
      stopStore();
    };
  }, [store, fraction, controller, project]);
  return (
    <g ref={layer} aria-hidden="true" pointerEvents="none" data-replay-field-dots="">
      {store.lapIds.map((id) => <circle key={id} data-field-lap={id} r="1.8" fill="var(--app-text-secondary)" stroke="var(--app-bg)" strokeWidth="0.5" />)}
    </g>
  );
}
