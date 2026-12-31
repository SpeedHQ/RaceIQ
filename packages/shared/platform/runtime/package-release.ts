type LatestReleaseFetch = (url: string, init: { signal: AbortSignal; redirect: "manual" }) => Promise<Response>;

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function versionParts(version: string): number[] | undefined {
  const parts = VERSION.exec(version)?.slice(1).map(Number);
  return parts?.every(Number.isSafeInteger) ? parts : undefined;
}

/** Undefined when either value is not a plain `major.minor.patch` version. */
export function comparePackageVersions(left: string, right: string): number | undefined {
  const a = versionParts(left);
  const b = versionParts(right);
  if (!a || !b) return undefined;
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
}

/** Same major version as `required` and not older. */
export function isCompatiblePackageVersion(version: string, required: string): boolean {
  const order = comparePackageVersions(version, required);
  return order !== undefined && order >= 0 && version.split(".")[0] === required.split(".")[0];
}

/** Reads where a `releases/latest` page redirects to; the target ends with the newest tag. */
export async function latestReleaseLocation(fetchImpl: LatestReleaseFetch, url: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetchImpl(url, { redirect: "manual", signal });
  if (response.status < 300 || response.status >= 400) throw new Error(`GitHub latest release request failed (${response.status})`);
  return response.headers.get("location");
}

/** The version in a tag `<tagPrefix><version>` at the end of `location`, or null for any other tag. */
export function releaseTagVersion(location: string | null, tagPrefix: string): string | null {
  const tag = location?.split("/").pop() ?? "";
  if (!tag.startsWith(tagPrefix)) return null;
  const version = tag.slice(tagPrefix.length);
  return versionParts(version) ? version : null;
}
