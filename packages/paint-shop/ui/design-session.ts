import type { PaintWarning, ChangeResult, PaintChange, PaintDesign, PaintDocument, PaintErrorCode } from "../contracts";
import { joinChanges, previewChange } from "./local-changes";
import { PaintRequestError, paintShopApi } from "./rpc";

/** How long a control must rest before its change is saved. */
const SETTLE_MS = 400;

export type PaintNotice =
  | { kind: "adopted" }
  | { kind: "refused"; code?: PaintErrorCode }
  | { kind: "warnings"; warnings: PaintWarning[] };

export interface DesignView {
  /** As the server last confirmed it. */
  saved: PaintDesign;
  /** The saved document with every change still on its way. */
  document: PaintDocument;
  /** The layer list itself is about to change, so its order and ids cannot be relied on. */
  restructuring: boolean;
  canUndo: boolean;
  notice?: PaintNotice;
}

interface QueuedChange { change: PaintChange; saved?: (result: ChangeResult) => void }
interface SaveWaiter { resolve(design: PaintDesign): void; reject(reason: unknown): void }

/** Holds the edits of one open design: shows them at once and saves them one after the other. */
export class DesignSession {
  private live?: PaintChange;
  private queue: QueuedChange[] = [];
  private waiters: SaveWaiter[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private sending = false;
  private refreshing = false;
  private readonly listeners = new Set<() => void>();
  private readonly onSaved: (design: PaintDesign) => void;
  private view: DesignView;

  constructor(saved: PaintDesign, onSaved: (design: PaintDesign) => void) {
    this.onSaved = onSaved;
    this.view = { saved, document: saved.document, restructuring: false, canUndo: saved.canUndo };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly read = () => this.view;

  /** Shows a change while its control moves and saves it once the control rests. */
  // fallow-ignore-next-line unused-class-member -- PaintShopEditor calls it through its session prop
  edit(change: PaintChange): void {
    const joined = this.live && joinChanges(this.live, change);
    if (!joined) this.settle();
    this.live = joined ?? change;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.settle(), SETTLE_MS);
    this.publish({ notice: undefined });
  }

  /** Saves a finished change, after the edits made before it. */
  // fallow-ignore-next-line unused-class-member -- PaintShopEditor calls it through its session prop
  commit(change: PaintChange, saved?: QueuedChange["saved"]): void {
    this.settle();
    this.queue.push({ change, saved });
    this.publish({ notice: undefined });
    void this.send();
  }

  /** Saves what a control still holds. */
  settle(): void {
    clearTimeout(this.timer);
    if (!this.live) return;
    this.queue.push({ change: this.live });
    this.live = undefined;
    void this.send();
  }

  /** The design once every edit made so far is saved. Fails when one of them is refused. */
  whenSaved(): Promise<PaintDesign> {
    this.settle();
    if (!this.sending) return Promise.resolve(this.view.saved);
    const { promise, resolve, reject } = Promise.withResolvers<PaintDesign>();
    this.waiters.push({ resolve, reject });
    return promise;
  }

  /** Waits until nothing is left to save, whether each edit was accepted or refused. */
  async whenIdle(): Promise<void> {
    this.settle();
    while (this.sending) await this.whenSaved().catch(() => {});
  }

  /** Reads the design again after someone else changed it. Calls made together read it once. */
  refresh(): void {
    if (this.refreshing) return;
    this.refreshing = true;
    queueMicrotask(() => {
      this.refreshing = false;
      this.reload().catch(() => {});
    });
  }

  async reload(): Promise<void> {
    this.sync(await paintShopApi.getDesign(this.view.saved.id));
  }

  /** Takes over a newer version read elsewhere. */
  sync(design: PaintDesign): void {
    if (design.revision > this.view.saved.revision) this.adopt(design);
  }

  private adopt(saved: PaintDesign, changes: Partial<DesignView> = {}): void {
    if (saved.revision <= this.view.saved.revision) {
      this.publish(changes);
      return;
    }
    this.onSaved(saved);
    this.publish({ ...changes, saved });
  }

  private async send(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    for (let next = this.queue[0]; next; next = this.queue[0]) {
      const { id, revision } = this.view.saved;
      try {
        const result = await paintShopApi.changeDesign(id, revision, next.change);
        this.queue.shift();
        const warnings = result.feedback?.warnings ?? [];
        this.adopt(result.design, warnings.length ? { notice: { kind: "warnings", warnings } } : {});
        next.saved?.(result);
      } catch (error) {
        this.refuse(error);
      }
    }
    this.sending = false;
    for (const { resolve } of this.waiters.splice(0)) resolve(this.view.saved);
  }

  private refuse(error: unknown): void {
    for (const { reject } of this.waiters.splice(0)) reject(error);
    const failure = error instanceof PaintRequestError ? error.failure : {};
    if (failure.code === "stale_revision" && failure.design) {
      this.queue = [];
      this.live = undefined;
      clearTimeout(this.timer);
      this.adopt(failure.design, { notice: { kind: "adopted" } });
      return;
    }
    this.queue.shift();
    this.publish({ notice: { kind: "refused", code: failure.code } });
  }

  private publish(changes: Partial<DesignView>): void {
    const view = { ...this.view, ...changes };
    const pending = this.queue.map(({ change }) => change);
    if (this.live) pending.push(this.live);
    this.view = {
      ...view,
      document: pending.reduce(previewChange, view.saved.document),
      restructuring: pending.some(({ type }) => type === "add_layer" || type === "undo"),
      canUndo: view.saved.canUndo || pending.length > 0,
    };
    for (const listener of this.listeners) listener();
  }
}
