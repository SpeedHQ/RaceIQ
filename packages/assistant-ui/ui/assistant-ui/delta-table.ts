interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const SIGNED_SECONDS = /^([+\-−])\s*(\d+(?:[.,]\d+)?)\s*s?$/;

function textOf(node: HastNode): string {
  return node.value ?? node.children?.map(textOf).join("") ?? "";
}

function descendants(node: HastNode, tagName: string): HastNode[] {
  return (node.children ?? []).flatMap((child) => (child.tagName === tagName ? [child] : descendants(child, tagName)));
}

function cellsOf(row: HastNode): HastNode[] {
  return (row.children ?? []).filter((child) => child.tagName === "th" || child.tagName === "td");
}

function markDeltas(table: HastNode) {
  const [header, ...rows] = descendants(table, "tr");
  if (!header) return;
  const column = cellsOf(header).findIndex((cell) => textOf(cell).includes("Δ"));
  if (column < 0) return;
  const deltas = rows.flatMap((row) => {
    const cell = cellsOf(row)[column];
    const match = cell && SIGNED_SECONDS.exec(textOf(cell).trim());
    return match ? [{ row, cell, slower: match[1] === "+", seconds: Number(match[2].replace(",", ".")) }] : [];
  });
  const largest = Math.max(0, ...deltas.map((delta) => delta.seconds));
  if (largest === 0) return;
  for (const { row, cell, slower, seconds } of deltas) {
    if (seconds === 0) continue;
    const delta = slower ? "loss" : "gain";
    cell.properties = { ...cell.properties, dataDelta: delta };
    row.properties = { ...row.properties, dataDelta: delta, dataDeltaShare: Math.round((seconds / largest) * 100) };
  }
}

/** Marks signed seconds in a table's Δ column, where + means slower, so rows can be drawn as time bars. */
export function rehypeDeltaTables() {
  return (tree: HastNode) => descendants(tree, "table").forEach(markDeltas);
}
