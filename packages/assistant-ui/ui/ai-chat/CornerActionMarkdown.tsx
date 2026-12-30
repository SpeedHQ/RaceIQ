"use client";

import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { CornerAction } from "@raceiq/lap-replay-contracts";
import { useCornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import { Button } from "@raceiq/client-ui/button";
import { CORNER_PILL } from "../ai/corner-pill";
import { rehypeDeltaTables } from "../assistant-ui/delta-table";
import { defaultComponents } from "../assistant-ui/markdown-text";
import { linkifyCornerActions } from "./corner-action-linkify";

type MarkdownComponents = NonNullable<React.ComponentProps<typeof ReactMarkdown>["components"]>;

export function CornerActionMarkdown({ text, actions }: { text: string; actions: readonly CornerAction[] }) {
  const cornerFocus = useCornerFocusController();
  const markdown = useMemo(() => linkifyCornerActions(text, actions), [actions, text]);
  const actionByHref = useMemo(
    () => new Map(actions.map((action) => [`#corner-action-${encodeURIComponent(action.id)}`, action])),
    [actions],
  );
  const components: MarkdownComponents = {
    ...defaultComponents,
    a: ({ href, children }) => {
      const action = href ? actionByHref.get(href) : undefined;
      if (!action) return <a href={href} className="aui-md-a text-app-accent hover:text-app-accent-hover underline underline-offset-2">{children}</a>;
      return (
        <Button
          type="button"
          variant="link"
          data-corner-action={action.id}
          className={CORNER_PILL}
          aria-label={action.label}
          title={action.label}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            cornerFocus.focus(action, { loop: event.shiftKey });
          }}
        >
          {children}
        </Button>
      );
    },
  };
  return (
    <div className="aui-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeDeltaTables]} components={components}>
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
