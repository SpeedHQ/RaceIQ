const repo = process.env.REPO!;
const pr = process.env.PR!;
const label = process.env.LABEL!;
const token = process.env.GH_TOKEN!;
const changed = process.env.CHANGED === "true";
const apiBase = process.env.GITHUB_API_URL!;

async function github(method: string, path: string, acceptedStatus: number, body?: unknown): Promise<void> {
  const response = await fetch(`${apiBase}/repos/${repo}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok && response.status !== acceptedStatus) {
    throw new Error(`GitHub API ${method} ${path} failed (${response.status}): ${await response.text()}`);
  }
}

if (changed) {
  const labelAlreadyExists = 422;
  await github("POST", "/labels", labelAlreadyExists, { name: label, color: "FFC0CB", description: "Pull request changes rendered dashboard UI" });
  await github("POST", `/issues/${pr}/labels`, 200, { labels: [label] });
} else {
  const labelNotOnPullRequest = 404;
  await github("DELETE", `/issues/${pr}/labels/${encodeURIComponent(label)}`, labelNotOnPullRequest);
}

export {};
