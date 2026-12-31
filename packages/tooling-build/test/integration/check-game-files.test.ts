import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gameCatalogDir, SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import sharp from "sharp";

const TOOL = resolve(import.meta.dir, "../../src/build/check-game-files.ts");
const edge = (offset: number) => `M${Array.from({ length: 12 }, (_, index) => `${index * 10},${offset + index}`).join(" L")}`;
const TRACK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><path class="track-limit left" d="${edge(0)}"/><path class="track-limit right" d="${edge(12)}"/></svg>`;
const ACC_CARS = "id,model,name,class\n0,porsche_991_gt3_r,Porsche 991 GT3 R,GT3\n1,ferrari_488_gt3,Ferrari 488 GT3,GT3\n";
const ACC_TRACKS = "id,name,variant,commonTrackName,setupFolder\n0,Monza,GP,monza,monza\n6,Spa-Francorchamps,GP,spa,spa\n";
const BIRDS_EYE = "fm-2023/images/tracks";
const meta = (slug: string) => readFileSync(join(SHARED_DIR, "tracks/meta", `${slug}.json`), "utf8");
let sandbox: string;
let source: string;
let picture: Buffer;

function git(...args: string[]): void {
  const result = Bun.spawnSync(["git", "-C", source, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function commit(files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), content);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "change");
}

function check(report: string) {
  const result = Bun.spawnSync([process.execPath, TOOL, "--source", source, "--base", "HEAD^1", "--report", join(sandbox, report)], { stdout: "pipe", stderr: "pipe" });
  return { exitCode: result.exitCode, problems: result.stderr.toString(), dir: join(sandbox, report) };
}

beforeAll(async () => {
  sandbox = mkdtempSync(join(tmpdir(), "raceiq-check-game-files-"));
  source = join(sandbox, "packs");
  mkdirSync(source);
  picture = await sharp({ create: { width: 64, height: 36, channels: 3, background: "#446688" } }).webp().toBuffer();
  git("init", "-q", "-b", "main");
  commit({
    "README.md": "packs",
    "acc/cars.csv": ACC_CARS,
    "acc/tracks.csv": ACC_TRACKS,
    "acc/tracks/monza.track.svg": TRACK,
    "acc/tracks/spa.track.svg": TRACK,
    "acc/images/cars/acc-0.jpg": picture,
    "shared/tracks/meta/monza.json": meta("monza"),
    "shared/tracks/meta/spa.json": meta("spa"),
    "shared/tracks/meta/laguna-seca.json": meta("laguna-seca"),
    "fm-2023/cars.csv": "247,1969,Toyota,2000GT\n",
    "fm-2023/car-specs.csv": readFileSync(join(gameCatalogDir("fm-2023"), "car-specs.csv"), "utf8").split("\n").slice(0, 2).join("\n"),
    "fm-2023/car-dimensions.csv": "ordinal,wheelbase,halfWheelbase,frontTrack,halfFrontTrack,rearTrack,halfRearTrack,bodyLength\n247,2.4,1.2,1.8,0.9,1.8,0.9,3.9\n",
    "fm-2023/tracks.csv": "ordinal,name,location,country,variant,lengthKm,commonTrackName\n0,Laguna Seca,California,usa,Full Circuit,3.60,laguna-seca\n",
    "fm-2023/tracks/laguna-seca-0.track.svg": TRACK,
    [`${BIRDS_EYE}/index.json`]: JSON.stringify({ 0: { file: "laguna-seca.webp", x: 0, z: 0, width: 10, height: 5 } }),
    [`${BIRDS_EYE}/laguna-seca.webp`]: picture,
  });
});

afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

test("a valid change passes and its pictures are saved before and after", () => {
  const changed = TRACK.replace("viewBox", "data-edited=\"1\" viewBox");
  commit({
    "acc/cars.csv": ACC_CARS.replace("Porsche 991 GT3 R,", "Porsche 991 GT3 R 2018,"),
    "acc/tracks/monza.track.svg": changed,
    "acc/images/cars/acc-1.jpg": picture,
  });
  const { exitCode, problems, dir } = check("valid");
  expect(problems).toBe("");
  expect(exitCode).toBe(0);
  expect(readFileSync(join(dir, "before/acc/tracks/monza.track.svg"), "utf8")).toBe(TRACK);
  expect(readFileSync(join(dir, "after/acc/tracks/monza.track.svg"), "utf8")).toBe(changed);
  expect(existsSync(join(dir, "before/acc/images/cars/acc-1.jpg"))).toBe(false);
  expect(readFileSync(join(dir, "summary.md"), "utf8")).toContain("1 added, 2 changed, 0 removed");
}, 60_000);

test("a track without a birds-eye picture is a known gap, not a problem", () => {
  commit({ [`${BIRDS_EYE}/index.json`]: "{}" });
  git("rm", "-q", `${BIRDS_EYE}/laguna-seca.webp`);
  git("commit", "-q", "--amend", "--no-edit");
  const { exitCode, problems, dir } = check("gap");
  expect(problems).toBe("");
  expect(exitCode).toBe(0);
  expect(readFileSync(join(dir, "summary.md"), "utf8")).toContain("no picture for track 0 (Laguna Seca Full Circuit)");
  git("reset", "-q", "--hard", "HEAD^1");
}, 60_000);

test("each broken file and link fails the check by name", () => {
  git("rm", "-q", "acc/tracks/spa.track.svg");
  commit({
    "acc/cars.csv": "id,model,name,class\n0,bmw_m4_gt3,BMW M4,GT3\n",
    "acc/tracks.csv": `${ACC_TRACKS}9,Imola,GP,imolaa,imola\n`,
    "acc/tracks/monza.track.svg": TRACK.slice(0, -20),
    "acc/tracks/unused.track.svg": TRACK.replace("track-limit right", "other"),
    "acc/images/cars/acc-0.jpg": picture.subarray(0, 30),
    "acc/images/cars/acc-1.jpg": Buffer.alloc(1024 * 1024 + 1),
    "acc/data/cars.csv": ACC_CARS,
    "acc/maps/monza.track.svg": TRACK,
    "gran-turismo/tracks/monza.track.svg": TRACK,
    "shared/tracks/meta/nowhere.json": meta("monza"),
    [`${BIRDS_EYE}/index.json`]: JSON.stringify({ 9999: { file: "gone.webp", x: 0, z: 0, width: 10, height: 5 } }),
  });
  const { exitCode, problems, dir } = check("broken");
  expect(exitCode).toBe(1);
  const about = (path: string) => problems.split("\n").filter((line) => line.startsWith(JSON.stringify(path))).join("\n");
  expect(about("acc/tracks/monza.track.svg")).toContain("cannot be opened");
  expect(about("acc/tracks/unused.track.svg")).toContain("no right track edge");
  expect(about("acc/tracks/unused.track.svg")).toContain("not used by any car or track of acc");
  expect(about("acc/images/cars/acc-0.jpg")).toContain("cannot be opened");
  expect(about("acc/images/cars/acc-1.jpg")).toContain("the limit for .jpg files is 1 MB");
  expect(about("acc/cars.csv")).toContain("car 0 (Porsche 991 GT3 R 2018) now stands for BMW M4");
  expect(about("acc/cars.csv")).toContain("car 1 (Ferrari 488 GT3) was removed");
  expect(about("acc/tracks.csv")).toContain("track 6 (Spa-Francorchamps GP) uses the missing file acc/tracks/spa.track.svg");
  expect(about("acc/tracks.csv")).toContain("track 9 (Imola GP) uses the layout name imolaa");
  expect(about("acc/data/cars.csv")).toContain("not used by any car or track of acc");
  expect(about("acc/maps/monza.track.svg")).toContain("not used by any car or track of acc");
  expect(about("gran-turismo/tracks/monza.track.svg")).toContain("is not in the folder");
  expect(about("shared/tracks/meta/nowhere.json")).toContain("which no game has");
  expect(about(`${BIRDS_EYE}/laguna-seca.webp`)).toContain("not listed in index.json");
  expect(about(`${BIRDS_EYE}/index.json`)).toContain("missing picture gone.webp");
  expect(about(`${BIRDS_EYE}/index.json`)).toContain("no such track");
  expect(readFileSync(join(dir, "summary.md"), "utf8")).toContain("acc/tracks/unused.track.svg");
}, 60_000);

test("a map that could run code, invalid JSON and a deleted game folder are reported by name", () => {
  git("rm", "-q", "-r", "acc");
  commit({
    "fm-2023/tracks/laguna-seca-0.track.svg": TRACK.replace("<path", '<path onclick="alert(1)"'),
    [`${BIRDS_EYE}/index.json`]: "{",
    "shared/tracks/detect-hints.json": "{",
  });
  const { exitCode, problems } = check("unsafe");
  expect(exitCode).toBe(1);
  const about = (path: string) => problems.split("\n").filter((line) => line.startsWith(JSON.stringify(path))).join("\n");
  expect(about("fm-2023/tracks/laguna-seca-0.track.svg")).toContain("which can run code");
  expect(about(`${BIRDS_EYE}/index.json`)).toContain("is not valid JSON");
  expect(about("shared/tracks/detect-hints.json")).toContain("is not valid JSON");
  expect(about("acc")).toContain("was removed");
}, 60_000);
