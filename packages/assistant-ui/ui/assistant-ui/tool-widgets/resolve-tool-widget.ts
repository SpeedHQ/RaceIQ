import { TOOL_WIDGET_SCHEMAS, type ToolWidgetName, type ToolWidgetResult } from "@raceiq/shared/integrations/ai/tool-widgets";
import { lapDelta } from "./lap-delta-rows";

interface ToolPart {
  toolName: string;
  result?: unknown;
  isError?: boolean | undefined;
  status: { readonly type: string };
}

/** Grouping and rendering both resolve every part on every streamed token, so each result is parsed once. */
const resolved = new WeakMap<object, { toolName: string; widget: ToolWidgetResult | null }>();

function isWidgetTool(toolName: string): toolName is ToolWidgetName {
  return Object.hasOwn(TOOL_WIDGET_SCHEMAS, toolName);
}

function hasContent(widget: ToolWidgetResult): boolean {
  switch (widget.tool) {
    case "compare_laps":
    case "get_compare_analysis":
    case "get_segment_gaps":
      return lapDelta(widget).rows.some(({ seconds }) => seconds !== null);
    default:
      return true;
  }
}

function parseWidget(tool: ToolWidgetName, result: object): ToolWidgetResult | null {
  const parsed = TOOL_WIDGET_SCHEMAS[tool].safeParse(result);
  if (!parsed.success) return null;
  const widget = { tool, data: parsed.data } as ToolWidgetResult;
  return hasContent(widget) ? widget : null;
}

/** The card for a finished tool call, or null when the call keeps the plain tool row. */
export function resolveToolWidget({ toolName, result, isError, status }: ToolPart): ToolWidgetResult | null {
  if (status.type !== "complete" || isError || !isWidgetTool(toolName)) return null;
  if (typeof result !== "object" || result === null) return null;
  const cached = resolved.get(result);
  if (cached?.toolName === toolName) return cached.widget;
  const widget = parseWidget(toolName, result);
  resolved.set(result, { toolName, widget });
  return widget;
}
