import { parse } from "@babel/parser";

type Node = { type: string; [key: string]: unknown };

const MODIFIERS = new Set(["only", "skip", "fixme", "fail"]);
const TEXT_TYPES = new Set(["StringLiteral", "TemplateLiteral", "BinaryExpression"]);

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && typeof (value as Node).type === "string";
}

function modifierOf(callee: Node): string | undefined {
  const { object, property } = callee as { object?: Node; property?: Node };
  return object?.type === "Identifier" && object.name === "test" ? String(property?.name ?? property?.value) : undefined;
}

function declaresTest(node: Node): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = node.callee as Node;
  const args = node.arguments as Node[];
  if (args.length < 2) return false;
  if (callee.type === "Identifier") return callee.name === "test";
  // `test.skip(condition, reason)` ends in text, a declaration in its body.
  return MODIFIERS.has(modifierOf(callee) ?? "") && !TEXT_TYPES.has(args.at(-1)!.type);
}

/** Counts Playwright test declarations in a spec, whatever expression gives the title. A test in a loop counts once. */
export function countBrowserTests(source: string): number {
  const pending: unknown[] = [parse(source, { sourceType: "module", plugins: ["typescript"] }).program];
  let count = 0;
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) pending.push(...value);
    else if (isNode(value)) {
      if (declaresTest(value)) count++;
      pending.push(...Object.values(value));
    }
  }
  return count;
}
