type ReprocessResponse = Pick<Response, "ok" | "status" | "json">;

type ReprocessResult = {
  reprocessed: number;
};

function isReprocessResult(value: unknown): value is ReprocessResult {
  return typeof value === "object" && value !== null && "reprocessed" in value && typeof value.reprocessed === "number";
}

export async function submitStaleSessionReprocess(request: () => Promise<ReprocessResponse>): Promise<ReprocessResult> {
  const response = await request();
  if (!response.ok) {
    throw new Error(`Reprocessing request failed with status ${response.status}`);
  }

  const result: unknown = await response.json();
  if (!isReprocessResult(result)) {
    throw new Error("Reprocessing request returned an invalid response");
  }
  return result;
}
