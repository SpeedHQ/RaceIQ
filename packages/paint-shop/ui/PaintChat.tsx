import { useEffect, useMemo, type PropsWithChildren } from "react";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { ChatPanel } from "@raceiq/assistant-ui/ui";
import { m } from "@raceiq/client-platform/messages";
import { fetchPaintChat, paintChatUrl } from "./rpc";
import type { PaintWarning } from "../contracts";
import { WARNING_LABELS } from "./labels";

const PAINT_TOOL_LABELS: Record<string, () => string> = {
  set_base_paint: m.paint_shop_tool_base,
  add_layer: m.paint_shop_tool_add,
  update_layer: m.paint_shop_tool_update,
  remove_layer: m.paint_shop_tool_remove,
  reorder_layers: m.paint_shop_tool_reorder,
  undo: m.paint_shop_tool_undo,
};

interface PaintToolResult { ok?: boolean; error?: unknown; message?: unknown; feedback?: { warnings?: PaintWarning[] } }

/** Input the tool could not read comes back with a `message` for the model, which then tries again. */
const isUnreadableInput = ({ error, message }: PaintToolResult) => typeof error !== "string" && typeof message === "string";
const refusalText = ({ error }: PaintToolResult) => typeof error === "string" ? error : m.paint_shop_error_failed();

interface PaintToolCallProps {
  toolName: string;
  /** Absent until the tool has finished. */
  result?: unknown;
  /** The tool changed the design. */
  onPainted(): void;
}

export function PaintToolCall({ toolName, result, onPainted }: PaintToolCallProps) {
  const outcome = result as PaintToolResult | undefined;
  const label = PAINT_TOOL_LABELS[toolName];
  const painted = !!label && outcome?.ok === true;
  useEffect(() => {
    if (painted) onPainted();
  }, [painted, onPainted]);
  if (!outcome) return <p className="my-1 text-app-compact text-app-text-muted">{m.paint_shop_tool_working()}</p>;
  if (isUnreadableInput(outcome)) return null;
  if (outcome.ok !== true) return <p className="my-1 text-app-compact text-status-warning">{m.paint_shop_tool_failed({ message: refusalText(outcome) })}</p>;
  return (
    <div className="my-1 text-app-compact text-app-text-muted">
      <p>{label ? label() : m.paint_shop_tool_checked()}</p>
      {outcome.feedback?.warnings?.map((warning) => <p key={warning} className="text-status-warning">{WARNING_LABELS[warning]()}</p>)}
    </div>
  );
}

export function PaintChat({ designId, carName, onPainted, className }: { designId: string; carName?: string; onPainted(): void; className?: string }) {
  const components = useMemo(() => ({
    ToolFallback: ({ toolName, result }: ToolCallMessagePartProps) => <PaintToolCall toolName={toolName} result={result} onPainted={onPainted} />,
    // The car is repainted when a tool's line mounts, so the lines must not hide in a collapsed group.
    ToolGroup: ({ children }: PropsWithChildren) => <>{children}</>,
  }), [onPainted]);
  return (
    <ChatPanel
      kind="paint"
      modelFeature="paintShop"
      api={paintChatUrl(designId)}
      fetchHistory={() => fetchPaintChat(designId)}
      historyQueryKey={["paint-shop", "chat", designId]}
      remountKey={designId}
      keyTerms={carName ? [carName] : undefined}
      components={components}
      onFinish={onPainted}
      className={className}
    />
  );
}
