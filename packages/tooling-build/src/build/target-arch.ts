/** Architecture dist/ is built for: the host's, unless `RACEIQ_BUILD_ARCH` asks Linux for the other one. */
export function targetArch(): string {
  const requested = process.env.RACEIQ_BUILD_ARCH;
  if (!requested) return process.arch;
  if (requested !== "x64" && requested !== "arm64") throw new Error(`RACEIQ_BUILD_ARCH must be x64 or arm64, got ${requested}`);
  if (requested !== process.arch && process.platform !== "linux") throw new Error("RACEIQ_BUILD_ARCH can only cross-build on Linux");
  return requested;
}
