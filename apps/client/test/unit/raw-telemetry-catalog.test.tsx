import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { m } from "@raceiq/client-platform/messages";
import { RawTelemetry } from "@/components/RawTelemetry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

function renderRow(gameId: TelemetryPacket["gameId"], packet: Record<string, unknown>, field: string) {
  const markup = renderToStaticMarkup(createElement(RawTelemetry, { packet: { gameId, ...packet } as unknown as TelemetryPacket }));
  const row = markup.match(new RegExp(`<div[^>]*data-telemetry-field="${field}"[^>]*>.*?</div>`, "s"))?.[0];
  if (!row) return null;
  const attribute = (name: string) => row.match(new RegExp(`data-telemetry-${name}="([^"]*)"`))?.[1];
  return { category: attribute("category"), unit: attribute("unit"), provenance: attribute("provenance"), html: row };
}

describe("RawTelemetry catalog metadata", () => {
  test("continuous parser variable renders as dynamic with its canonical unit and provenance", () => {
    expect(renderRow("fm-2023", { Speed: 30.5 }, "Speed")).toMatchObject({
      category: "dynamic",
      unit: "m/s",
      provenance: "parser:packages/game-fm-2023/src/parser.ts",
    });
  });

  test("derived static variable renders as static", () => {
    expect(renderRow("f1-2025", { NumCylinders: 6 }, "NumCylinders")).toMatchObject({
      category: "static",
      unit: "count",
      provenance: "derivation:packages/tooling-catalog/src/catalog/derived-projections.ts",
    });
  });

  test("session-update and pit-snapshot variables render as event", () => {
    expect(renderRow("iracing", { FuelCapacity: 60 }, "FuelCapacity")?.category).toBe("event");
    expect(renderRow("iracing", { TireWearFL: 0.9 }, "TireWearFL")?.category).toBe("event");
  });

  test("variables the game does not provide render as unsupported with the unavailable reason", () => {
    const placeholder = renderRow("fm-2023", {}, "DrsActive");
    expect(placeholder).toMatchObject({ category: "unsupported", unit: "boolean", provenance: "unavailable:parser-placeholder" });
    expect(placeholder!.html).toContain(m.rawtel_unavailable());

    expect(renderRow("iracing", { TireTempFL: 80 }, "TireTempFL")).toMatchObject({
      category: "unsupported",
      unit: "°C",
      provenance: "unavailable:source-not-provided",
    });
    expect(renderRow("f1-2025", {}, "HandBrake")).toMatchObject({ category: "unsupported", unit: "0–255" });
  });

  test("a supported game keeps the live value for the same field other games lack", () => {
    const row = renderRow("fm-2023", { HandBrake: 12 }, "HandBrake");
    expect(row).toMatchObject({ category: "dynamic", unit: "0–255" });
    expect(row!.html).toContain(">12<");
  });
});
