import { useEffect, useMemo, useState } from "react";
import type { LiveEngineerDecisionReasonV1, LiveEngineerQueueSnapshotV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { DevPipelineEventWireV1 } from "@raceiq/shared/telemetry/live/contracts";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { devEventsStore, useDevEventsStore } from "./events-store";

const SOURCE_OPTIONS = ["all", "race-strategy", "race-engineer", "proximity-radar"].map((value) => ({ value, label: value === "all" ? "All sources" : value }));
const ALL_TYPES = "all";

type BadgeVariant = "neutral" | "info" | "success" | "warning" | "danger";
const reasonVariant: Record<LiveEngineerDecisionReasonV1, BadgeVariant> = {
  selected: "success",
  expired: "warning",
  "wrong-session": "danger",
  "semantic-duplicate": "neutral",
  "cooldown-active": "info",
  "queue-capacity": "danger",
  "context-blocked": "warning",
};
const priorityVariant = { high: "danger", normal: "info", low: "neutral" } as const satisfies Record<string, BadgeVariant>;

const formatClock = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : `${date.toLocaleTimeString([], { hour12: false })}.${String(date.getMilliseconds()).padStart(3, "0")}`;
};
const formatMs = (ms: number): string => `${(ms / 1000).toFixed(2)}s`;
const stringifyPayload = (payload: unknown): string => JSON.stringify(payload, null, 2) ?? "undefined";

type PendingItem = LiveEngineerQueueSnapshotV1["pending"][number];

function QueueControls({ wanted, subscribed, paused }: { wanted: boolean; subscribed: boolean; paused: boolean }) {
  const { setSubscriptionWanted: setWanted, togglePause, clearEvents } = devEventsStore.actions;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={subscribed ? "success" : wanted ? "warning" : "neutral"}>
        {subscribed ? "Subscribed" : wanted ? "Connecting…" : "Unsubscribed"}
      </Badge>
      <Button variant="outline" size="app-sm" onClick={() => setWanted(!wanted)}>
        {wanted ? "Unsubscribe" : "Subscribe"}
      </Button>
      <Button variant="outline" size="app-sm" onClick={togglePause}>
        {paused ? "Resume" : "Pause"}
      </Button>
      <Button variant="outline" size="app-sm" onClick={clearEvents}>
        Clear
      </Button>
    </div>
  );
}

function PendingRow({ item, sessionTimeMs }: { item: PendingItem; sessionTimeMs: number }) {
  return (
    <tr className="border-b border-app-border last:border-0">
      <td className="px-3 py-2"><Badge variant={priorityVariant[item.priority]}>{item.priority}</Badge></td>
      <td className="px-3 py-2 font-medium">{item.actionKey}</td>
      <td className="px-3 py-2">{item.cooldownGroup}</td>
      <td className="px-3 py-2 font-mono text-xs">{item.candidateId}</td>
      <td className="px-3 py-2 tabular-nums">{item.createdSessionTimeMs} ms</td>
      <td className="px-3 py-2 tabular-nums">{item.expiresSessionTimeMs} ms</td>
      <td className="px-3 py-2 tabular-nums">{formatMs(item.expiresSessionTimeMs - sessionTimeMs)}</td>
    </tr>
  );
}

function RecentDecisions({ queue }: { queue: LiveEngineerQueueSnapshotV1 }) {
  return (
    <>
      <h4 className="mt-5 text-sm font-semibold">Recent decisions</h4>
      {queue.recentDecisions.length === 0 ? (
        <p className="mt-2 text-sm text-app-text-muted">No decisions yet.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {queue.recentDecisions.map((decision, index) => (
            <li key={`${decision.candidateId}-${decision.decidedSessionTimeMs}-${index}`} className="flex flex-wrap items-center gap-3 rounded border border-app-border bg-app-surface-alt p-3 text-sm">
              <Badge variant={reasonVariant[decision.reason]}>{decision.reason}</Badge>
              <span className="font-mono text-xs">{decision.candidateId}</span>
              <span className="ml-auto text-xs text-app-text-muted tabular-nums">
                {formatMs(decision.decidedSessionTimeMs)} ({formatMs(queue.sessionTimeMs - decision.decidedSessionTimeMs)} ago)
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function QueueSnapshot({ queue }: { queue: LiveEngineerQueueSnapshotV1 }) {
  return (
    <>
      <p className="mt-1 text-xs text-app-text-muted">Snapshot at session {formatMs(queue.sessionTimeMs)}</p>
      <div className="mt-3 overflow-x-auto rounded border border-app-border">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-app-border bg-app-surface-alt text-xs text-app-text-muted">
            <tr>
              <th className="px-3 py-2">Priority</th>
              <th className="px-3 py-2">Action</th>
              <th className="px-3 py-2">Cooldown group</th>
              <th className="px-3 py-2">Candidate</th>
              <th className="px-3 py-2">Created</th>
              <th className="px-3 py-2">Expires</th>
              <th className="px-3 py-2">Remaining</th>
            </tr>
          </thead>
          <tbody>
            {queue.pending.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-3 text-app-text-muted">Queue empty.</td>
              </tr>
            ) : (
              queue.pending.map((item) => (
                <PendingRow key={item.candidateId} item={item} sessionTimeMs={queue.sessionTimeMs} />
              ))
            )}
          </tbody>
        </table>
      </div>
      <RecentDecisions queue={queue} />
    </>
  );
}

function EventItem({ event }: { event: DevPipelineEventWireV1 }) {
  return (
    <li className="rounded border border-app-border bg-app-surface-alt p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-mono text-xs text-app-text-muted">{formatClock(event.createdAt)}</span>
        <Badge variant="info">{event.source}</Badge>
        <span className="font-medium">{event.type}</span>
        <Badge variant={event.durable ? "success" : "neutral"}>{event.durable ? "durable" : "transient"}</Badge>
        <span className="ml-auto text-xs text-app-text-muted">session {event.sessionId ?? "—"} · lap {event.lap ?? "—"}</span>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-xs text-app-text-muted">Payload</summary>
        <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap text-xs">{stringifyPayload(event.payload)}</pre>
      </details>
    </li>
  );
}

function EventList({ visible, hasEvents }: { visible: readonly DevPipelineEventWireV1[]; hasEvents: boolean }) {
  if (visible.length === 0) return <p className="mt-3 text-sm text-app-text-muted">{hasEvents ? "No events match the filters." : "No events received."}</p>;
  return (
    <ul className="mt-3 space-y-2">
      {visible.map((event) => <EventItem key={event.id} event={event} />)}
    </ul>
  );
}

export function DevEventQueuePanel() {
  const wanted = useDevEventsStore((state) => state.subscriptionWanted);
  const subscribed = useDevEventsStore((state) => state.subscribed);
  const paused = useDevEventsStore((state) => state.paused);
  const events = useDevEventsStore((state) => state.events);
  const queue = useDevEventsStore((state) => state.queue);
  const { setSubscriptionWanted: setWanted } = devEventsStore.actions;
  const [source, setSource] = useState("all");
  const [type, setType] = useState(ALL_TYPES);
  const [text, setText] = useState("");

  useEffect(() => {
    setWanted(true);
    return () => setWanted(false);
  }, [setWanted]);

  const typeOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const event of events) if (source === "all" || event.source === source) seen.add(event.type);
    return [{ value: ALL_TYPES, label: "All types" }, ...[...seen].sort().map((value) => ({ value, label: value }))];
  }, [events, source]);

  const visible = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return events.filter(
      (event) => (source === "all" || event.source === source) && (type === ALL_TYPES || event.type === type) && (needle === "" || `${event.source} ${event.type}`.toLowerCase().includes(needle)),
    );
  }, [events, source, type, text]);

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Event Queue</h2>
          <p className="text-sm text-app-text-muted">Live server event pipeline and race engineer runtime queue.</p>
        </div>
        <QueueControls wanted={wanted} subscribed={subscribed} paused={paused} />
      </div>

      <section className="mt-6">
        <h3 className="font-semibold">Race engineer queue</h3>
        {queue === null ? (
          <p className="mt-2 text-sm text-app-text-muted">No queue snapshot received yet.</p>
        ) : (
          <QueueSnapshot queue={queue} />
        )}
      </section>

      <section className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">
            Event stream <span className="text-xs font-normal text-app-text-muted">{visible.length} / {events.length}{paused ? " · paused" : ""}</span>
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <SearchSelect value={source} onChange={(value) => { setSource(value); setType(ALL_TYPES); }} options={SOURCE_OPTIONS} ariaLabel="Source filter" className="w-44" />
            <SearchSelect value={type} onChange={setType} options={typeOptions} ariaLabel="Type filter" className="w-52" />
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Filter text"
              aria-label="Filter text"
              className="h-8 w-40 rounded border border-app-border bg-app-surface-alt px-2 text-sm"
            />
          </div>
        </div>
        <EventList visible={visible} hasEvents={events.length > 0} />
      </section>
    </div>
  );
}
