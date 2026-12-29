import { expect, test } from "bun:test";
import { createEvoCarModels } from "../../server/evo-scene/car-models";

function carModels(sizes: Record<string, number>, maxBytes: number) {
  const built: string[] = [];
  const load = createEvoCarModels(async (model) => {
    built.push(model);
    return new ArrayBuffer(sizes[model]!);
  }, maxBytes);
  return { built, load: (model: string) => load(model, true) };
}

test("drops the least recently used car once the size limit is passed", async () => {
  const { built, load } = carModels({ a: 40, b: 40, c: 40 }, 100);
  for (const model of ["a", "b", "a", "c", "a", "c"]) await load(model);
  expect(built).toEqual(["a", "b", "c"]);
  await load("b");
  expect(built).toEqual(["a", "b", "c", "b"]);
});

test("keeps the last built car even when it alone exceeds the limit", async () => {
  const { built, load } = carModels({ a: 40, huge: 500 }, 100);
  for (const model of ["a", "huge", "huge", "a", "a"]) await load(model);
  expect(built).toEqual(["a", "huge", "a"]);
});

test("builds one car at a time, also after a failed build", async () => {
  const started: string[] = [];
  const builds = new Map(["a", "b", "c"].map((model) => [model, Promise.withResolvers<ArrayBuffer>()]));
  const load = createEvoCarModels((model) => {
    started.push(model);
    return builds.get(model)!.promise;
  });
  const [a, b, c] = ["a", "b", "c"].map((model) => load(model, true));
  await Bun.sleep(0);
  expect(started).toEqual(["a"]);

  builds.get("a")!.resolve(new ArrayBuffer(1));
  await a;
  await Bun.sleep(0);
  expect(started).toEqual(["a", "b"]);

  const failed = expect(b).rejects.toThrow("Unreadable car");
  builds.get("b")!.reject(new Error("Unreadable car"));
  await failed;
  await Bun.sleep(0);
  expect(started).toEqual(["a", "b", "c"]);

  builds.get("c")!.resolve(new ArrayBuffer(1));
  expect((await c)?.byteLength).toBe(1);
});
