import { useEffect, useId, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import type { NormalizedRect, ScreenStandingsGame, ScreenStandingsRead } from "@raceiq/shared/telemetry/live/screen-standings";
import { BoardBoxEditor } from "./BoardBoxEditor";
import { boxFromRegion, boxLimits, defaultBox, moveBox, regionFromBox, resizeBox, type BoardBox, type BoxLimits, type ImageSize } from "./board-box";
import { isAnswerTimeout, takeBoardSnapshot, testBoardArea } from "./requests";
import { StandingsTable } from "./StandingsTable";

interface Props {
  gameId: ScreenStandingsGame;
  gameName: string;
  savedRegion: NormalizedRect | null;
  saving: boolean;
  saveFailed: boolean;
  onSave: (region: NormalizedRect) => void;
  onClose: () => void;
}

export function BoardAreaDialog({ open, ...props }: Props & { open: boolean }) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) props.onClose(); }}>
      <DialogContent size="wide" className="max-w-[min(72rem,calc(100%-2rem))]">
        <DialogHeader>
          <DialogTitle className="pr-8">{m.settings_standings_area_title({ game: props.gameName })}</DialogTitle>
          <DialogDescription>{props.gameId === "fm-2023" ? m.settings_standings_area_forza() : m.settings_standings_area_evo()}</DialogDescription>
        </DialogHeader>
        <BoardAreaForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

function useObjectUrl(blob: Blob | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl(null);
    };
  }, [blob]);
  return url;
}

interface PlacedBox { box: BoardBox; limits: BoxLimits }

function placeBox(gameId: ScreenStandingsGame, region: NormalizedRect | null, image: ImageSize): PlacedBox {
  const limits = boxLimits(gameId, image);
  return { limits, box: region ? boxFromRegion(region, limits) : defaultBox(gameId, limits) };
}

/** The snapshot, the box on it and the test of that box. Any change to the box or the snapshot clears the test. */
function useBoardArea(gameId: ScreenStandingsGame, savedRegion: NormalizedRect | null) {
  const [region, setRegion] = useState(savedRegion);
  const [image, setImage] = useState<ImageSize | null>(null);
  const snapshot = useQuery({
    queryKey: ["screen-standings-snapshot", gameId],
    queryFn: ({ signal }) => takeBoardSnapshot(gameId, signal),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const test = useMutation({ mutationFn: testBoardArea });
  const src = useObjectUrl(snapshot.data?.image);
  const placed = image && placeBox(gameId, region, image);
  const isSettled = src !== null && !snapshot.isFetching && !snapshot.isError;
  const ready = isSettled && snapshot.data && placed ? { ...placed, requestId: snapshot.data.requestId } : null;

  function changeRegion(next: NormalizedRect | null) {
    setRegion(next);
    test.reset();
  }

  return {
    snapshot,
    test,
    src,
    placed,
    ready,
    setImage,
    changeBox: (box: BoardBox) => { if (placed) changeRegion(regionFromBox(box, placed.limits)); },
    resetBox: () => changeRegion(null),
    takeAnother: () => {
      test.reset();
      void snapshot.refetch();
    },
  };
}

function BoardAreaForm({ gameId, savedRegion, saving, saveFailed, onSave, onClose }: Props) {
  const helpId = useId();
  const { snapshot, test, src, placed, ready, setImage, changeBox, resetBox, takeAnother } = useBoardArea(gameId, savedRegion);

  return (
    <>
      <SnapshotStatus isFetching={snapshot.isFetching} error={snapshot.error} onRetry={takeAnother} />
      {src && !snapshot.isError && (
        <>
          <p id={helpId} className="text-app-detail text-app-text-secondary">{m.settings_standings_area_help()}</p>
          <BoardBoxEditor gameId={gameId} src={src} placed={placed} helpId={helpId} onImageSize={setImage} onChange={changeBox} />
        </>
      )}
      {ready && (
        <>
          <BoxFields box={ready.box} limits={ready.limits} onChange={changeBox} />
          <BoxActions
            testing={test.isPending}
            onTest={() => test.mutate({ requestId: ready.requestId, gameId, region: regionFromBox(ready.box, ready.limits) })}
            onReset={resetBox}
            onNewSnapshot={takeAnother}
          />
        </>
      )}
      <div aria-live="polite">{test.data && <TestRows read={test.data} />}</div>
      {test.isError && <ErrorText>{m.settings_standings_test_error()}</ErrorText>}
      {saveFailed && <ErrorText>{m.settings_standings_save_error()}</ErrorText>}
      <DialogFooter>
        <Button variant="app-outline" onClick={onClose}>{m.common_cancel()}</Button>
        <Button disabled={!ready || saving} onClick={() => { if (ready) onSave(regionFromBox(ready.box, ready.limits)); }}>{saving ? m.common_saving() : m.common_save()}</Button>
      </DialogFooter>
    </>
  );
}

function ErrorText({ children }: { children: string }) {
  return <p role="alert" className="text-app-detail text-status-danger">{children}</p>;
}

function SnapshotStatus({ isFetching, error, onRetry }: { isFetching: boolean; error: Error | null; onRetry: () => void }) {
  if (isFetching) return <p role="status" className="text-app-detail text-app-text-secondary">{m.settings_standings_snapshot_waiting()}</p>;
  if (!error) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <p className="text-app-detail text-status-danger">{isAnswerTimeout(error) ? m.settings_standings_snapshot_timeout() : m.settings_standings_snapshot_error()}</p>
      <Button className="!rounded-full" onClick={onRetry}>{m.settings_standings_try_again()}</Button>
    </div>
  );
}

function BoxActions({ testing, onTest, onReset, onNewSnapshot }: { testing: boolean; onTest: () => void; onReset: () => void; onNewSnapshot: () => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button className="!rounded-full" disabled={testing} onClick={onTest}>{testing ? m.settings_standings_testing() : m.settings_standings_test()}</Button>
      <Button variant="outline" className="!rounded-full" onClick={onReset}>{m.settings_standings_reset()}</Button>
      <Button variant="outline" className="!rounded-full" onClick={onNewSnapshot}>{m.settings_standings_new_snapshot()}</Button>
    </div>
  );
}

function BoxFields({ box, limits, onChange }: { box: BoardBox; limits: BoxLimits; onChange: (box: BoardBox) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3 @lg/dialog:grid-cols-4">
      <PixelField label={m.settings_standings_left()} value={box.x} onCommit={(x) => onChange(moveBox(box, x - box.x, 0, limits))} />
      <PixelField label={m.settings_standings_top()} value={box.y} onCommit={(y) => onChange(moveBox(box, 0, y - box.y, limits))} />
      <PixelField label={m.settings_standings_width()} value={box.width} onCommit={(width) => onChange(resizeBox(box, width, limits))} />
      <PixelField label={m.settings_standings_height()} value={box.height} onCommit={(height) => onChange(resizeBox(box, height * limits.aspect, limits))} />
    </div>
  );
}

/** Applies on Enter or when it loses focus, so a half-typed number is not corrected to the smallest size. */
function PixelField({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);

  function commit() {
    if (draft === null) return;
    setDraft(null);
    const typed = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(typed)) onCommit(typed);
  }

  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-app-detail text-app-text-secondary">{label}</Label>
      <Input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className="tabular-nums"
        value={draft ?? String(Math.round(value))}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") commit(); }}
      />
    </div>
  );
}

function TestRows({ read }: { read: ScreenStandingsRead }) {
  if (read.rows.length === 0) return <p className="text-app-detail text-app-text">{m.settings_standings_test_empty()}</p>;
  return (
    <div className="space-y-2">
      <p className="text-app-detail text-app-text">{m.settings_standings_test_found()}</p>
      <StandingsTable
        label={m.settings_standings_test_rows()}
        rows={read.rows.map(({ position, name, gap, penalty }) => ({ position: position?.text ?? null, name: name?.text ?? null, gap: gap?.text ?? null, penalty: penalty?.text ?? null }))}
      />
    </div>
  );
}
