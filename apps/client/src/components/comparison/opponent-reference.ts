import { useOpponentLapCatalog, useOpponentLapComparison } from "@raceiq/client-platform/hooks/opponents";
import type { OpponentLapCatalog, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useEffect, useMemo } from "react";
import { isLapReady, type CompareSelection } from "./compare-selection";

function isOutdatedReference(catalog: OpponentLapCatalog, opponentLapId: string | null, revision: string | null) {
  if (opponentLapId == null) return false;
  return catalog.sourceRevision !== revision
    || (catalog.indexState === "ready" && !catalog.laps.some((lap) => lap.opponentLapId === opponentLapId));
}

function opponentReplay(playerLap: LapMeta, opponent: OpponentLapSummary, sourceRevision: string) {
  const { mode, comparableSemanticIds, opponentLapId } = opponent;
  if (mode !== "telemetry"
    || !comparableSemanticIds.includes("race.competitor.scoring-time")
    || !comparableSemanticIds.includes("race.competitor.lap-start-time")) return null;
  return {
    kind: "opponent" as const, playerLap, opponent,
    reference: { kind: "opponent" as const, playerLapId: playerLap.id, opponentLapId, sourceRevision },
  };
}

/** Drops an opponent lap that the current catalog no longer has. */
function useDropOutdatedReference(selection: CompareSelection, catalog: OpponentLapCatalog | undefined, catalogSettled: boolean) {
  const { referenceMode, opponentLapId, opponentRevision, setOpponentLapId, setOpponentRevision, setOpponentReferenceInvalidated } = selection;
  useEffect(() => {
    if (referenceMode !== "opponent" || !catalogSettled || !catalog) return;
    const outdated = isOutdatedReference(catalog, opponentLapId, opponentRevision);
    if (!outdated && catalog.indexState !== "not-required") return;
    setOpponentReferenceInvalidated(outdated);
    setOpponentLapId(null);
    setOpponentRevision(null);
  }, [referenceMode, catalogSettled, catalog, opponentRevision, opponentLapId]);
}

/** The recorded opponent lap that the player's lap A is compared with. */
export function useOpponentReference(selection: CompareSelection) {
  const { referenceMode, lapA, visibleLapAId, opponentLapId, opponentRevision } = selection;
  const playerLapReady = isLapReady(lapA);
  const catalogQuery = useOpponentLapCatalog(referenceMode === "opponent" && playerLapReady ? visibleLapAId : null);
  const { data: catalog, error: catalogError } = catalogQuery;
  const readyCatalog = catalog?.indexState === "ready" && !catalogError && playerLapReady ? catalog : undefined;
  const summary = readyCatalog?.laps.find((lap) => lap.opponentLapId === opponentLapId);
  const sourceRevision = readyCatalog?.sourceRevision;
  const selectionValid = summary != null && opponentRevision === sourceRevision;
  useDropOutdatedReference(selection, catalog, !catalogQuery.isFetching && !catalogError);

  const request = referenceMode === "opponent" && selectionValid && opponentLapId && sourceRevision
    ? { opponentLapId, sourceRevision, step: 1 as const }
    : null;
  const comparisonQuery = useOpponentLapComparison(visibleLapAId, request);
  const replayComparison = useMemo(
    () => lapA && summary && opponentRevision && selectionValid ? opponentReplay(lapA, summary, opponentRevision) : null,
    [lapA, summary, opponentRevision, selectionValid],
  );
  return {
    catalog, readyCatalog, summary, selectionValid, replayComparison,
    comparison: readyCatalog && !comparisonQuery.error ? comparisonQuery.data : undefined,
    loading: isCatalogLoading(catalogQuery) || comparisonQuery.isFetching,
    error: catalogError ?? comparisonQuery.error,
    refreshCatalog: () => { void catalogQuery.refetch(); },
  };
}

/** The regular checks while the server prepares the index do not count as loading. */
function isCatalogLoading({ isLoading, isFetching, data }: ReturnType<typeof useOpponentLapCatalog>) {
  const preparing = data?.indexState === "queued" || data?.indexState === "building";
  return isLoading || (isFetching && !preparing);
}
