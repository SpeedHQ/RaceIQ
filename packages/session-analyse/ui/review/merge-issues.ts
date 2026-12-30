import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { m } from "@raceiq/client-platform/messages";

const SEVERITY_RANK: Record<TuneIssue["severity"], number> = { info: 0, warn: 1, critical: 2 };

/** Splits "Understeer on mid (Δ0.126 rad)" into what happened and how much. */
function readDetail(detail: string): { text: string; value: string | null; size: number } {
  const [, text, value, size] = /^(.*) \((Δ([\d.]+)[^)]*)\)$/.exec(detail) ?? [];
  return text && value ? { text, value, size: Number(size) } : { text: detail, value: null, size: 0 };
}

/** One issue per thing that happened. A repeated one keeps the place and value of its worst moment. */
export function mergeIssues(issues: readonly TuneIssue[]): TuneIssue[] {
  const groups = new Map<string, { worst: TuneIssue; count: number }>();
  for (const issue of issues) {
    const { text, size } = readDetail(issue.detail);
    const key = `${issue.kind}|${text}`;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { worst: issue, count: 1 });
      continue;
    }
    group.count++;
    const rank = SEVERITY_RANK[issue.severity] - SEVERITY_RANK[group.worst.severity];
    if (rank > 0 || (rank === 0 && size > readDetail(group.worst.detail).size)) group.worst = issue;
  }
  return [...groups.values()].map(({ worst, count }) => {
    if (count === 1) return worst;
    const { text, value } = readDetail(worst.detail);
    return { ...worst, detail: value ? m.review_issue_repeated_worst({ issue: text, count, value }) : m.review_issue_repeated({ issue: text, count }) };
  });
}
