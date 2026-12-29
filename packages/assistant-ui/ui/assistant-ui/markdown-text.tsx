"use client";

import "@assistant-ui/react-markdown/styles/dot.css";

import { type CodeHeaderProps, MarkdownTextPrimitive, unstable_memoizeMarkdownComponents as memoizeMarkdownComponents, useIsMarkdownCodeBlock } from "@assistant-ui/react-markdown";
import { defaultParseSearch, Link } from "@tanstack/react-router";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type CSSProperties, type FC, memo, useState } from "react";

import remarkGfm from "remark-gfm";

import { rehypeDeltaTables } from "./delta-table";
import { TooltipIconButton } from "./tooltip-icon-button";
import { m } from "@raceiq/client-platform/messages";
import { Table, TableCell, TableHead, TableRow } from "@raceiq/client-ui/table";
import { cn } from "@raceiq/frontend-pure/class-names";

type DeltaProps = { "data-delta"?: "loss" | "gain"; "data-delta-share"?: number | string };
const DELTA_TEXT = { loss: "text-status-danger", gain: "text-status-success" };
const DELTA_BAR = {
  loss: "bg-[linear-gradient(var(--status-danger),var(--status-danger))]",
  gain: "bg-[linear-gradient(var(--status-success),var(--status-success))]",
};

const MarkdownTextImpl = () => {
  return <MarkdownTextPrimitive remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeDeltaTables]} className="aui-md" components={defaultComponents} defer />;
};

export const MarkdownText = memo(MarkdownTextImpl);

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  return (
    <div className="aui-code-header-root mt-3 flex items-center justify-between rounded-t-xl bg-app-card-raised px-3 py-1 text-app-label">
      <span className="aui-code-header-language text-muted-foreground font-medium lowercase">{language}</span>
      <TooltipIconButton tooltip={m.ai_chat_copy()} onClick={onCopy}>
        {!isCopied && <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />}
        {isCopied && <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />}
      </TooltipIconButton>
    </div>
  );
};

const useCopyToClipboard = ({ copiedDuration = 3000 }: { copiedDuration?: number } = {}) => {
  const [isCopied, setIsCopied] = useState<boolean>(false);

  const copyToClipboard = (value: string) => {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }

    navigator.clipboard.writeText(value).then(
      () => {
        setIsCopied(true);
        setTimeout(() => setIsCopied(false), copiedDuration);
      },
      () => {},
    );
  };

  return { isCopied, copyToClipboard };
};

export const defaultComponents = memoizeMarkdownComponents({
  h1: ({ className, ...props }) => <h1 className={cn("aui-md-h1 mt-5 mb-2 scroll-m-20 text-app-title font-semibold tracking-tight first:mt-0 last:mb-0", className)} {...props} />,
  h2: ({ className, ...props }) => <h2 className={cn("aui-md-h2 mt-5 mb-2 scroll-m-20 text-app-heading font-semibold tracking-tight first:mt-0 last:mb-0", className)} {...props} />,
  h3: ({ className, ...props }) => <h3 className={cn("aui-md-h3 mt-4 mb-1.5 scroll-m-20 text-app-body font-semibold first:mt-0 last:mb-0", className)} {...props} />,
  h4: ({ className, ...props }) => <h4 className={cn("aui-md-h4 mt-3.5 mb-1 scroll-m-20 text-app-subtext font-semibold first:mt-0 last:mb-0", className)} {...props} />,
  h5: ({ className, ...props }) => <h5 className={cn("aui-md-h5 mt-3 mb-1 text-app-detail font-semibold first:mt-0 last:mb-0", className)} {...props} />,
  h6: ({ className, ...props }) => <h6 className={cn("aui-md-h6 mt-3 mb-1 text-app-detail font-medium first:mt-0 last:mb-0", className)} {...props} />,
  p: ({ className, ...props }) => <p className={cn("aui-md-p my-3 leading-relaxed first:mt-0 last:mb-0", className)} {...props} />,
  a: ({ className, href, ...props }) => {
    const linkClassName = cn("aui-md-a text-app-accent hover:text-app-accent-hover underline underline-offset-2", className);
    let url: URL | null = null;
    try {
      if (href) url = new URL(href, window.location.href);
    } catch {
      // Leave malformed or unsupported URLs to the native anchor.
    }
    if (url && (url.protocol === "http:" || url.protocol === "https:") && url.origin === window.location.origin && !href?.startsWith("#") && !props.download && (!props.target || props.target === "_self")) {
      return <Link {...props} className={linkClassName} to={url.pathname} search={defaultParseSearch(url.search)} hash={url.hash.slice(1)} />;
    }
    return <a {...props} className={linkClassName} href={href} />;
  },
  blockquote: ({ className, ...props }) => <blockquote className={cn("aui-md-blockquote border-muted-foreground/30 text-muted-foreground my-3 border-s-2 ps-4", className)} {...props} />,
  ul: ({ className, ...props }) => <ul className={cn("aui-md-ul marker:text-muted-foreground my-3 ms-5 list-disc [&>li]:mt-1", className)} {...props} />,
  ol: ({ className, ...props }) => <ol className={cn("aui-md-ol marker:text-muted-foreground my-3 ms-5 list-decimal [&>li]:mt-1", className)} {...props} />,
  hr: ({ className, ...props }) => <hr className={cn("aui-md-hr border-muted-foreground/20 my-3", className)} {...props} />,
  table: ({ children }) => (
    <div className="my-3 max-w-full">
      <Table containerClassName="rounded-xl border-0 bg-app-card-raised">{children}</Table>
    </div>
  ),
  th: ({ style, children }) => <TableHead className="text-left" style={style}>{children}</TableHead>,
  td: ({ style, children, ...props }) => {
    const delta = (props as DeltaProps)["data-delta"];
    return (
      <TableCell className={cn("py-1.5 text-left whitespace-normal", delta && "font-mono whitespace-nowrap tabular-nums", delta && DELTA_TEXT[delta])} style={style}>
        {children}
      </TableCell>
    );
  },
  tr: ({ children, ...props }) => {
    const { "data-delta": delta, "data-delta-share": share } = props as DeltaProps;
    if (!delta) return <TableRow>{children}</TableRow>;
    return (
      <TableRow className={cn("bg-[length:var(--delta-share)_2px] bg-left-bottom bg-no-repeat", DELTA_BAR[delta])} style={{ "--delta-share": `${share}%` } as CSSProperties}>
        {children}
      </TableRow>
    );
  },
  li: ({ className, ...props }) => <li className={cn("aui-md-li leading-relaxed", className)} {...props} />,
  strong: ({ className, ...props }) => <strong className={cn("aui-md-strong font-semibold text-app-text", className)} {...props} />,
  sup: ({ className, ...props }) => <sup className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)} {...props} />,
  pre: ({ className, ...props }) => (
    <pre className={cn("aui-md-pre overflow-x-auto rounded-t-none rounded-b-xl bg-app-card-raised p-3 wrap-normal text-app-label leading-relaxed", className)} {...props} />
  ),
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return <code className={cn(!isCodeBlock && "aui-md-inline-code bg-muted rounded-sm px-1 py-0.5 font-mono text-[0.9em]", className)} {...props} />;
  },
  CodeHeader,
});
