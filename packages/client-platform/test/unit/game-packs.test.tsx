import { act, fireEvent, render, renderHook, screen, testQueryClient } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { useCarImageSource, useGamePack, watchGamePacks } from "../../src/hooks/game-packs";
import { telemetryStore } from "../../src/stores/telemetry";

const { setGamePacks, setVersionInfo } = telemetryStore.actions;
const pack = (gameId: GamePackStatus["gameId"], state: GamePackStatus["state"], receivedBytes?: number): GamePackStatus =>
  ({ gameId, state, progress: receivedBytes === undefined ? null : { receivedBytes, totalBytes: 100 }, error: null, usingOlderVersion: false });
const load = (...packs: GamePackStatus[]) => act(() => setVersionInfo({ packs } as unknown as VersionInfo));

afterEach(() => { act(() => setVersionInfo(null as never)); });

test("a status message before version info is ignored, later ones replace the list", () => {
  const { result } = renderHook(() => useGamePack("lmu"));
  act(() => setGamePacks([pack("lmu", "queued")]));
  expect(result.current).toBeNull();
  load(pack("lmu", "downloading", 10));
  expect(result.current?.progress?.receivedBytes).toBe(10);
  act(() => setGamePacks([pack("lmu", "ready")]));
  expect(result.current?.state).toBe("ready");
  act(() => setGamePacks([]));
  expect(result.current).toBeNull();
});

test("track data reloads once when a pack becomes ready, not while it downloads", () => {
  const client = testQueryClient();
  const outline = ["track-outline", "1", "lmu"];
  const stale = () => client.getQueryState(outline)!.isInvalidated;
  client.setQueryData(outline, []);
  client.setQueryData(["laps"], []);
  load(pack("lmu", "downloading", 10));
  const stop = watchGamePacks(client);
  setGamePacks([pack("lmu", "downloading", 60)]);
  expect(stale()).toBe(false);
  setGamePacks([pack("lmu", "ready")]);
  expect(stale()).toBe(true);
  expect(client.getQueryState(["laps"])!.isInvalidated).toBe(false);

  client.setQueryData(outline, []);
  setGamePacks([pack("lmu", "ready"), pack("acc", "queued")]);
  expect(stale()).toBe(false);
  stop();
  setGamePacks([pack("acc", "ready")]);
  expect(stale()).toBe(false);
});

function CarImage({ url }: { url: string | null }) {
  const { key, src, onError } = useCarImageSource("acc", url);
  return src ? <img key={key} src={src} alt="Car" onError={onError} /> : <p>No image</p>;
}

test("an image missing before the download loads once the pack is ready", () => {
  load(pack("acc", "downloading", 10));
  render(<CarImage url="/game-images/acc/cars/acc-1.webp" />);
  fireEvent.error(screen.getByRole("img"));
  expect(screen.getByText("No image")).toBeDefined();
  act(() => setGamePacks([pack("acc", "downloading", 80)]));
  expect(screen.queryByRole("img")).toBeNull();
  act(() => setGamePacks([pack("acc", "ready")]));
  expect(screen.getByRole("img").getAttribute("src")).toBe("/game-images/acc/cars/acc-1.webp");
});

test("a broken image does not hide the next car's", () => {
  const { rerender } = render(<CarImage url="/game-images/acc/cars/acc-1.webp" />);
  fireEvent.error(screen.getByRole("img"));
  rerender(<CarImage url="/game-images/acc/cars/acc-2.webp" />);
  expect(screen.getByRole("img").getAttribute("src")).toBe("/game-images/acc/cars/acc-2.webp");
  rerender(<CarImage url={null} />);
  expect(screen.getByText("No image")).toBeDefined();
});
