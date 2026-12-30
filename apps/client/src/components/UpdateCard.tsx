import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { m } from "@raceiq/client-platform/messages";
import { isClosingStage, updateStore, type UpdateView } from "@raceiq/client-platform/stores/update";
import { QUIET_PILL, ReleaseNotesDialog, UpdateAction, UpdateStatus, updateTitle } from "@raceiq/settings/ui";
import { focusUpdateTile, UPDATE_TILE_SELECTOR } from "./UpdateTile";

const RELOAD_SECONDS = 5;

function ReloadCountdown() {
  const [seconds, setSeconds] = useState(RELOAD_SECONDS);
  useEffect(() => {
    if (seconds === 0) {
      window.location.reload();
      return;
    }
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  return <p className="text-app-detail tabular-nums text-app-text-secondary">{m.update_refreshing()} {seconds}s</p>;
}

function isOnPageOrTile(target: Element): boolean {
  return target === document.body || target.closest(UPDATE_TILE_SELECTOR) !== null;
}

function OpenUpdateCard({ update }: { update: UpdateView }) {
  const cardRef = useRef<HTMLElement>(null);
  const { stage, version } = update;
  const closable = !isClosingStage(stage);
  const downloading = stage === "downloading";
  const canDecide = stage === "available" || stage === "link";

  const close = () => {
    focusUpdateTile();
    updateStore.actions.dismiss(version);
  };

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    if (updateStore.get().openedLive !== null) card.focus({ preventScroll: true });
    const measure = () => document.documentElement.style.setProperty("--update-card-clearance", `${card.getBoundingClientRect().height + 8}px`);
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    measure();
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty("--update-card-clearance");
    };
  }, []);

  useEffect(() => {
    if (!closable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Element)) return;
      const inCard = cardRef.current?.contains(event.target) ?? false;
      if (!inCard && !isOnPageOrTile(event.target)) return;
      if (inCard) focusUpdateTile();
      updateStore.actions.dismiss(version);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closable, version]);

  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      aria-labelledby="update-card-title"
      style={{ bottom: "calc(1rem + var(--radio-dock-clearance, 0px))" }}
      className="fixed right-4 z-40 w-[calc(100vw-2rem)] space-y-4 rounded-2xl bg-app-card-raised p-5 text-app-text ring-1 ring-app-bg outline-none @3xl/shell:w-90"
    >
      <div className="flex h-7 items-center justify-between gap-3">
        <h2 id="update-card-title" className="text-app-heading font-semibold">{updateTitle(update)}</h2>
        {closable && (
          <Button type="button" variant="close-action" size="icon-sm" aria-label={m.common_close()} onClick={close}>
            <X aria-hidden="true" className="size-4" />
          </Button>
        )}
      </div>
      <div className="flex items-center justify-between gap-3">
        <DotNumber value={downloading ? `${update.percent}%` : version} className="text-app-instrument-value" />
        <ReleaseNotesDialog update={update} onLater={close} />
      </div>
      <UpdateStatus update={update} />
      {stage === "complete" && <ReloadCountdown />}
      {closable && (
        <div className="flex gap-2">
          <UpdateAction update={update} />
          <Button type="button" className={QUIET_PILL} onClick={close}>{canDecide ? m.update_later() : m.common_close()}</Button>
        </div>
      )}
    </section>
  );
}

function announcement(update: UpdateView | null): string {
  if (!update || update.live || update.stage === "managed") return "";
  const text = `${updateTitle(update)}, v${update.version}`;
  return update.stage === "failed" && update.error ? `${text}. ${update.error}` : text;
}

/** The corner card for a new version, and the polite announcement that goes with it. */
export function UpdateCard({ update, open }: { update: UpdateView | null; open: boolean }) {
  return (
    <>
      <p role="status" className="sr-only">{announcement(update)}</p>
      {update && open && <OpenUpdateCard update={update} />}
    </>
  );
}
