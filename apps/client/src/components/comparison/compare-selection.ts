import { compareTrackSearch, type CompareSearch } from "@raceiq/client-platform/routes/game-routes";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { useNavigate } from "@tanstack/react-router";
import { type RefObject, useEffect, useRef, useState } from "react";

type ReferenceMode = "player" | "opponent";

interface Choice {
  track: string | null;
  carA: string | null;
  carB: string | null;
  lapA: number | null;
  lapB: number | null;
  reference: ReferenceMode;
  opponentLap: string | null;
  opponentRevision: string | null;
}

function linkedChoice(search: CompareSearch): Choice {
  return {
    track: search.track ?? null,
    carA: search.carA ?? null,
    carB: search.carB ?? null,
    lapA: search.lapA ?? null,
    lapB: search.lapB ?? null,
    reference: search.reference ?? "player",
    opponentLap: search.opponentLap ?? null,
    opponentRevision: search.opponentRevision ?? null,
  };
}

const lapPairOf = (choice: Choice) => [choice.lapA, choice.lapB, choice.reference, choice.opponentLap, choice.opponentRevision];
const choiceKey = (choice: Choice) => JSON.stringify([choice.track, choice.carA, choice.carB, ...lapPairOf(choice)]);

const lapById = (laps: LapMeta[], id: number | null) => id == null ? undefined : laps.find((lap) => lap.id === id);
const idOf = (lap: LapMeta | null) => lap?.id ?? null;

/** URL selections can outlive a track/car switch; never query a hidden lap. */
function visibleLap(lap: LapMeta | undefined, trackId: string | null, carId: string | null): LapMeta | null {
  return lap && lap.trackId === trackId && lap.carId === carId ? lap : null;
}

export const isLapReady = (lap: LapMeta | null) => lap?.processing.state === "ready";
const unfinishedLap = (lap: LapMeta | null) => isLapReady(lap) ? null : lap;

/** The track, cars and laps being compared, and the refs that keep them and the URL in step. */
export function useCompareSelection(search: CompareSearch, laps: LapMeta[], gameId: GameId | null) {
  const linked = linkedChoice(search);
  const [selectedTrack, setSelectedTrack] = useState(linked.track);
  const [carAId, setCarAId] = useState(linked.carA);
  const [carBId, setCarBId] = useState(linked.carB);
  const [lapAId, setLapAId] = useState(linked.lapA);
  const [lapBId, setLapBId] = useState(linked.lapB);
  const [requestedReferenceMode, setReferenceMode] = useState(linked.reference);
  const referenceMode = gameId === "lmu" ? requestedReferenceMode : "player";
  const [opponentLapId, setOpponentLapId] = useState(linked.opponentLap);
  const [opponentRevision, setOpponentRevision] = useState(linked.opponentRevision);
  const [opponentReferenceInvalidated, setOpponentReferenceInvalidated] = useState(false);

  const storedLapA = lapById(laps, lapAId);
  const storedLapB = lapById(laps, lapBId);
  const contextLap = storedLapA ?? storedLapB;
  const lapA = visibleLap(storedLapA, selectedTrack, carAId);
  const lapB = visibleLap(storedLapB, selectedTrack, carBId);
  const comparableLapA = referenceMode === "player" && isLapReady(lapA) ? lapA : null;
  const comparableLapB = referenceMode === "player" && isLapReady(lapB) ? lapB : null;

  const linkedKey = choiceKey(linked);
  const writtenKeyRef = useRef(linkedKey);
  const seenKeyRef = useRef(linkedKey);
  const applyingKeyRef = useRef<string | null>(null);
  const prevTrackRef = useRef<string | null | undefined>(undefined);
  const prevCarARef = useRef<string | null | undefined>(undefined);
  const prevCarBRef = useRef<string | null | undefined>(undefined);
  const restoring = seenKeyRef.current !== linkedKey && writtenKeyRef.current !== linkedKey;

  return {
    linked, linkedKey, writtenKeyRef, seenKeyRef, applyingKeyRef, prevTrackRef, prevCarARef, prevCarBRef,
    selectedTrack, setSelectedTrack, carAId, setCarAId, carBId, setCarBId, lapAId, setLapAId, lapBId, setLapBId,
    referenceMode, setReferenceMode, opponentLapId, setOpponentLapId, opponentRevision, setOpponentRevision,
    opponentReferenceInvalidated, setOpponentReferenceInvalidated,
    storedLapA, storedLapB, contextLap, lapA, lapB,
    visibleLapAId: idOf(lapA),
    visibleLapBId: idOf(lapB),
    comparisonLapAId: idOf(comparableLapA),
    comparisonLapBId: idOf(comparableLapB),
    playerLapsReady: isLapReady(lapA) && isLapReady(lapB),
    /** The chosen lap whose recording still has to be processed. */
    processingLap: referenceMode === "opponent" ? unfinishedLap(lapA) : unfinishedLap(lapA) ?? unfinishedLap(lapB),
    /** The track the page is about to show, also before a changed link has been applied. */
    upcomingTrack: restoring ? linked.track : selectedTrack ?? contextLap?.trackId,
  };
}

export type CompareSelection = ReturnType<typeof useCompareSelection>;

/** Applies the selection of a link that the page did not write itself. */
export function useRestoreLinkedSelection(selection: CompareSelection) {
  const { linked, linkedKey, writtenKeyRef, seenKeyRef, applyingKeyRef, prevTrackRef, prevCarARef, prevCarBRef } = selection;
  const { setSelectedTrack, setCarAId, setCarBId, setLapAId, setLapBId, setReferenceMode, setOpponentReferenceInvalidated, setOpponentLapId, setOpponentRevision } = selection;
  useEffect(() => {
    if (seenKeyRef.current === linkedKey) return;
    seenKeyRef.current = linkedKey;
    if (writtenKeyRef.current === linkedKey) return;
    applyingKeyRef.current = linkedKey;
    prevTrackRef.current = linked.track;
    prevCarARef.current = linked.carA;
    prevCarBRef.current = linked.carB;
    setSelectedTrack(linked.track);
    setCarAId(linked.carA);
    setCarBId(linked.carB);
    setLapAId(linked.lapA);
    setLapBId(linked.lapB);
    setReferenceMode(linked.reference);
    setOpponentReferenceInvalidated(false);
    setOpponentLapId(linked.opponentLap);
    setOpponentRevision(linked.opponentRevision);
  }, [linkedKey, linked.track, linked.carA, linked.carB, linked.lapA, linked.lapB, linked.reference, linked.opponentLap, linked.opponentRevision]);
}

function opponentSearch({ reference, opponentLap, opponentRevision }: Choice) {
  if (reference !== "opponent") return { reference: undefined, opponentLap: undefined, opponentRevision: undefined };
  return {
    reference,
    opponentLap: opponentLap ?? undefined,
    opponentRevision: opponentLap ? opponentRevision ?? undefined : undefined,
  };
}

function searchWithChoice(previous: Record<string, unknown>, choice: Choice, cursor: unknown) {
  const rest = { ...previous };
  delete rest.track;
  delete rest.layout;
  delete rest.trackLayout;
  return {
    ...compareTrackSearch(choice.track),
    ...rest,
    carA: choice.carA ?? undefined,
    carB: choice.carB ?? undefined,
    lapA: choice.lapA ?? undefined,
    lapB: choice.lapB ?? undefined,
    ...opponentSearch(choice),
    cursor,
  };
}

/** Writes the selection to the URL. A lap chosen on the page drops the linked cursor. */
export function useSelectionInUrl(selection: CompareSelection, navigate: ReturnType<typeof useNavigate>, forgetCursor: () => void) {
  const { selectedTrack, carAId, carBId, lapAId, lapBId, referenceMode, opponentLapId, opponentRevision, writtenKeyRef, applyingKeyRef } = selection;
  const writtenLapPairRef = useRef<string | null>(null);
  const hasWrittenRef = useRef(false);
  useEffect(() => {
    const choice: Choice = { track: selectedTrack, carA: carAId, carB: carBId, lapA: lapAId, lapB: lapBId, reference: referenceMode, opponentLap: opponentLapId, opponentRevision };
    const key = choiceKey(choice);
    if (applyingKeyRef.current != null && applyingKeyRef.current !== key) return;
    const lapPair = JSON.stringify(lapPairOf(choice));
    const lapsChangedHere = hasWrittenRef.current && applyingKeyRef.current == null && writtenLapPairRef.current !== lapPair;
    writtenLapPairRef.current = lapPair;
    if (lapsChangedHere) forgetCursor();
    applyingKeyRef.current = null;
    writtenKeyRef.current = key;
    navigate({
      search: (previous: Record<string, unknown>) => searchWithChoice(previous, choice, lapsChangedHere ? undefined : previous.cursor) as never,
      replace: true,
      resetScroll: false,
    });
    hasWrittenRef.current = true;
  }, [selectedTrack, carAId, carBId, lapAId, lapBId, referenceMode, opponentLapId, opponentRevision, navigate, forgetCursor]);
}

/** Records the filled-in value as the previous one, so it does not count as a change by the driver. */
function fillIn(current: string | null, linked: string | null | undefined, previousRef: RefObject<string | null | undefined>, choose: (value: string) => void) {
  if (current != null || linked == null) return;
  previousRef.current = linked;
  choose(linked);
}

/** Fills in the track and cars of linked laps, and clears what a new track or car no longer fits. */
export function useDependentSelection(selection: CompareSelection) {
  const { contextLap, storedLapA, storedLapB, selectedTrack, carAId, carBId, prevTrackRef, prevCarARef, prevCarBRef } = selection;
  const { setSelectedTrack, setCarAId, setCarBId, setLapAId, setLapBId } = selection;
  // Reset car/lap selections when track changes (skip initial mount to preserve URL params)
  useEffect(() => {
    if (prevTrackRef.current === undefined) {
      prevTrackRef.current = selectedTrack;
    } else if (prevTrackRef.current !== selectedTrack) {
      prevTrackRef.current = selectedTrack;
      setCarAId(null);
      setCarBId(null);
      setLapAId(null);
      setLapBId(null);
    }
  }, [selectedTrack]);

  // Reset lap A when car A changes, default car B to same
  useEffect(() => {
    if (prevCarARef.current === undefined) {
      prevCarARef.current = carAId;
    } else if (prevCarARef.current !== carAId) {
      prevCarARef.current = carAId;
      setLapAId(null);
      if (carAId != null && carBId == null) {
        setCarBId(carAId);
      }
    }
  }, [carAId]);

  // Reset lap B when car B changes
  useEffect(() => {
    if (prevCarBRef.current === undefined) {
      prevCarBRef.current = carBId;
    } else if (prevCarBRef.current !== carBId) {
      prevCarBRef.current = carBId;
      setLapBId(null);
    }
  }, [carBId]);

  // Saved chat links carry lap IDs only; restore their track/car context once laps load.
  // Runs after the resets above, which would take a value filled in during the same pass for a change by the driver.
  useEffect(() => {
    fillIn(selectedTrack, contextLap?.trackId, prevTrackRef, setSelectedTrack);
    fillIn(carAId, storedLapA?.carId, prevCarARef, setCarAId);
    fillIn(carBId, storedLapB?.carId, prevCarBRef, setCarBId);
  }, [contextLap, storedLapA, storedLapB, selectedTrack, carAId, carBId]);
}
