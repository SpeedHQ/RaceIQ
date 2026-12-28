import { describe, expect, test } from "bun:test";
import { rehypeDeltaTables } from "../../ui/assistant-ui/delta-table";

type Node = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] };

const text = (value: string): Node => ({ type: "text", value });
const element = (tagName: string, children: Node[]): Node => ({ type: "element", tagName, properties: {}, children });

function deltasOf(header: string, values: string[]) {
  const rows = values.map((value, index) => element("tr", [element("td", [text(`T${index + 1}`)]), element("td", [element("strong", [text(value)])])]));
  const head = element("thead", [element("tr", [element("th", [text("Corner")]), element("th", [text(header)])])]);
  rehypeDeltaTables()({ type: "root", children: [element("table", [head, element("tbody", rows)])] });
  return rows.map((row) => row.properties);
}

describe("delta tables", () => {
  test("marks slower and faster rows and scales bars to the largest delta", () => {
    expect(deltasOf("Δ A vs B", ["+0.200 s", "-0.050 s"])).toEqual([
      { dataDelta: "loss", dataDeltaShare: 100 },
      { dataDelta: "gain", dataDeltaShare: 25 },
    ]);
  });

  test("reads decimal commas and the Unicode minus sign", () => {
    expect(deltasOf("Δ zu Runde 2", ["+0,4 s", "−0,1 s"])).toEqual([
      { dataDelta: "loss", dataDeltaShare: 100 },
      { dataDelta: "gain", dataDeltaShare: 25 },
    ]);
  });

  test("leaves other tables, zero and unreadable values unmarked", () => {
    expect(deltasOf("Change", ["+0.2 s"])).toEqual([{}]);
    expect(deltasOf("Δ", ["n/a", "+0 s", "0.2 s", "+12 km/h"])).toEqual([{}, {}, {}, {}]);
    expect(deltasOf("Δ", [])).toEqual([]);
  });
});
