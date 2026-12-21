import type { LiveEngineerCandidateV1, LiveEngineerDecisionReasonV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";

export interface LiveEngineerRuntimeCandidate extends LiveEngineerCandidateV1 {
  sessionId: string;
  timelineEpoch: number;
  sourceSequence: number;
  priority: "high" | "normal" | "low";
  createdSessionTimeMs: number;
  expiresSessionTimeMs: number;
}
export interface LiveEngineerDecisionV1 { candidateId: string; decisionId: string; reason: LiveEngineerDecisionReasonV1; decidedSessionTimeMs: number; }
export interface LiveEngineerRuntimeOptionsV1 {
  now?: () => number;
  maxQueue?: number;
  cooldownMs?: number;
  onDecision?: (decision: LiveEngineerDecisionV1) => void;
  onSelected?: (candidate: LiveEngineerRuntimeCandidate) => void;
  onChange?: () => void;
  revalidate?: (candidate: LiveEngineerRuntimeCandidate) => boolean;
}
const RANK = { high: 0, normal: 1, low: 2 } as const;
const SEMANTIC_RETENTION_MS = 60_000;

export class LiveEngineerRuntime {
  private readonly now: () => number;
  private readonly maxQueue: number;
  private readonly cooldownMs: number;
  private readonly onDecision?: (decision: LiveEngineerDecisionV1) => void;
  private readonly onSelected?: (candidate: LiveEngineerRuntimeCandidate) => void;
  private readonly onChange?: () => void;
  private readonly revalidate: (candidate: LiveEngineerRuntimeCandidate) => boolean;
  private readonly queue: LiveEngineerRuntimeCandidate[] = [];
  private readonly semantic = new Map<string, number>();
  private readonly cooldown = new Map<string, number>();
  private readonly fastestBypassUsed = new Map<string, number>();
  private readonly recent: LiveEngineerDecisionV1[] = [];
  private currentSession: string | undefined;
  private currentEpoch = 0;
  constructor(options: LiveEngineerRuntimeOptionsV1 = {}) {
    this.now = options.now ?? (() => Date.now()); this.maxQueue = options.maxQueue ?? 3; this.cooldownMs = options.cooldownMs ?? 60_000;
    this.onDecision = options.onDecision; this.onSelected = options.onSelected; this.onChange = options.onChange; this.revalidate = options.revalidate ?? (() => true);
  }
  reset(sessionId?: string, timelineEpoch = this.currentEpoch + 1): void { const hadPending = this.queue.length > 0; this.queue.length = 0; this.semantic.clear(); this.cooldown.clear(); this.fastestBypassUsed.clear(); this.currentSession = sessionId; this.currentEpoch = timelineEpoch; if (hadPending) this.onChange?.(); }
  submit(candidate: LiveEngineerRuntimeCandidate): LiveEngineerDecisionV1 {
    const now = this.now(); this.prune(now);
    const make = (reason: LiveEngineerDecisionReasonV1): LiveEngineerDecisionV1 => { const d = { candidateId: candidate.candidateId, decisionId: `${candidate.candidateId}/${candidate.policyVersion}`, reason, decidedSessionTimeMs: now }; this.recent.push(d); this.recent.splice(0, Math.max(0, this.recent.length - 64)); this.onDecision?.(d); this.onChange?.(); return d; };
    if (candidate.expiresSessionTimeMs <= now) return make("expired");
    if (this.currentSession !== undefined && (candidate.sessionId !== this.currentSession || candidate.timelineEpoch !== this.currentEpoch)) return make("wrong-session");
    if (this.semantic.has(candidate.candidateId)) return make("semantic-duplicate");
    const last = this.cooldown.get(candidate.cooldownGroup);
    const render = candidate.renderParameters;
    const bypassFastest = "relation" in render && render.relation === "fastest-in-class" && !this.fastestBypassUsed.has(candidate.cooldownGroup);
    if (last !== undefined && now - last < this.cooldownMs && !bypassFastest) return make("cooldown-active");
    if (bypassFastest) this.fastestBypassUsed.set(candidate.cooldownGroup, now);
    this.semantic.set(candidate.candidateId, now); this.queue.push(candidate); this.queue.sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.sourceSequence - b.sourceSequence);
    if (this.queue.length > this.maxQueue) { const dropped = this.queue.pop()!; if (dropped.candidateId === candidate.candidateId) return make("queue-capacity"); this.onDecision?.({ candidateId: dropped.candidateId, decisionId: `${dropped.candidateId}/${dropped.policyVersion}`, reason: "queue-capacity", decidedSessionTimeMs: now }); }
    return make("selected");
  }
  selectNext(now = this.now()): LiveEngineerRuntimeCandidate | null {
    return this.selectReady(now, 1)[0] ?? null;
  }
  selectReady(now = this.now(), max = Number.POSITIVE_INFINITY): LiveEngineerRuntimeCandidate[] {
    this.prune(now);
    const ready: LiveEngineerRuntimeCandidate[] = [];
    let changed = false;
    while (ready.length < max && this.queue.length) { const candidate = this.queue.shift()!; changed = true; if (candidate.expiresSessionTimeMs <= now) { this.decide(candidate, "expired", now); continue; } if (!this.revalidate(candidate)) { this.decide(candidate, "context-blocked", now); continue; } this.cooldown.set(candidate.cooldownGroup, now); this.onSelected?.(candidate); ready.push(candidate); }
    if (changed) this.onChange?.();
    return ready;
  }
  get pendingCount(): number { return this.queue.length; }
  get pending(): readonly LiveEngineerRuntimeCandidate[] { return this.queue; }
  get diagnostics(): readonly LiveEngineerDecisionV1[] { return this.recent; }
  clear(): void { this.reset(this.currentSession, this.currentEpoch); }
  private decide(candidate: LiveEngineerRuntimeCandidate, reason: LiveEngineerDecisionReasonV1, now: number): void { const d = { candidateId: candidate.candidateId, decisionId: `${candidate.candidateId}/${candidate.policyVersion}`, reason, decidedSessionTimeMs: now }; this.recent.push(d); this.onDecision?.(d); }
  private prune(now: number): void {
    for (const [key, at] of this.cooldown) if (now - at >= this.cooldownMs) this.cooldown.delete(key);
    for (const [key, at] of this.fastestBypassUsed) if (now - at >= this.cooldownMs) this.fastestBypassUsed.delete(key);
    const retention = Math.max(this.cooldownMs, SEMANTIC_RETENTION_MS);
    for (const [key, at] of this.semantic) if (now - at >= retention) this.semantic.delete(key);
  }
}
