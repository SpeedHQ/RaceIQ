import { m } from "@raceiq/client-platform/messages";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";

interface PanelSectionHeaderProps {
  title: string;
  collapsed?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}

function CollapseButton({ title, collapsed, onToggle }: { title: string; collapsed: boolean | undefined; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex items-center gap-1 text-app-caption text-app-text-muted hover:text-app-text"
      aria-expanded={!collapsed}
      aria-label={collapsed ? m.section_expand_named({ title }) : m.section_collapse_named({ title })}
    >
      {collapsed ? <ChevronDown className="size-3" /> : <ChevronUp className="size-3" />}
      {collapsed ? m.section_expand() : m.section_collapse()}
    </button>
  );
}

export function PanelSectionHeader({ title, collapsed, onToggle, children }: PanelSectionHeaderProps) {
  return (
    <div className="flex w-full items-center justify-between">
      <span className="text-app-caption font-semibold uppercase tracking-wider text-app-text-muted">{title}</span>
      <div className="flex items-center gap-3">
        {onToggle && <CollapseButton title={title} collapsed={collapsed} onToggle={onToggle} />}
        {children}
      </div>
    </div>
  );
}
