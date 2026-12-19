"use client";

import { type ReactNode, useMemo, useState } from "react";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { m } from "@/paraglide/messages";

export interface Combobox02Option {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
  /** Short tag shown after the label in the list, e.g. "Recommended". */
  badge?: string;
  /** Control beside the option that stays usable when the option is disabled. */
  action?: ReactNode;
}

export interface Combobox02Props {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: Combobox02Option[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  className?: string;
  fallbackLabel?: string;
  popupHeader?: ReactNode;
  clearOnOpen?: boolean;
}

interface OptionGroup {
  value: string;
  items: Combobox02Option[];
}

function groupOptions(options: Combobox02Option[]): OptionGroup[] {
  const groups: OptionGroup[] = [];
  for (const option of options) {
    const groupName = option.group ?? "";
    let group = groups.at(-1);
    if (!group || group.value !== groupName) {
      group = { value: groupName, items: [] };
      groups.push(group);
    }
    group.items.push(option);
  }
  return groups;
}

export function Combobox02({
  id,
  value,
  onChange,
  options,
  placeholder = m.common_search_placeholder(),
  ariaLabel,
  disabled = false,
  className = "w-full max-w-xs",
  fallbackLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  popupHeader,
  clearOnOpen = false,
}: Combobox02Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen && clearOnOpen) setSearch("");
    setOpen(nextOpen);
  }
  const optionsWithFallback = useMemo(() => {
    if (!value || options.some((option) => option.value === value) || !fallbackLabel) return options;
    return [...options, { value, label: fallbackLabel }];
  }, [fallbackLabel, options, value]);
  const groups = useMemo(() => groupOptions(optionsWithFallback), [optionsWithFallback]);
  const selectedOption = optionsWithFallback.find((option) => option.value === value) ?? null;
  const focusClass = "[&:has([data-slot=input-group-control]:focus-visible)]:border-app-accent";

  return (
    <Combobox
      open={open}
      onOpenChange={handleOpenChange}
      openOnInputClick
      items={groups}
      value={selectedOption}
      inputValue={clearOnOpen ? (open ? search : selectedOption?.label ?? "") : undefined}
      onInputValueChange={clearOnOpen ? setSearch : undefined}
      disabled={disabled}
      onValueChange={(option) => {
        if (option && "value" in option && !("items" in option)) {
          onChange(option.value);
          setOpen(false);
        }
      }}
    >
      <ComboboxInput
        id={id}
        aria-label={ariaLabel ?? placeholder}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        placeholder={clearOnOpen && open ? "" : placeholder}
        showTrigger={false}
        onClick={() => handleOpenChange(true)}
        className={cn("w-full border-app-border-input bg-transparent dark:bg-transparent [&_[data-slot=input-group-control]]:pr-8", focusClass, className)}
      >
        <button
          type="button"
          aria-label={open ? "Hide options" : "Show options"}
          aria-expanded={open}
          disabled={disabled}
          onClick={() => handleOpenChange(!open)}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-app-text-muted hover:text-app-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-app-accent"
        >
          <ChevronDownIcon aria-hidden="true" className="size-4" />
        </button>
      </ComboboxInput>
      <ComboboxContent className="border border-app-border-input bg-app-surface-alt text-app-text shadow-lg">
        {popupHeader && <div className="border-b border-app-border-input p-2">{popupHeader}</div>}
        <ComboboxEmpty>{m.common_no_results()}</ComboboxEmpty>
        <ComboboxList aria-label={placeholder}>
          {(group) => (
            <ComboboxGroup key={`${group.value}-${groups.indexOf(group)}`} items={group.items}>
              {group.value && <ComboboxLabel className="border-t border-app-border-input bg-app-surface px-3 py-1 text-app-text-muted first:border-t-0">{group.value}</ComboboxLabel>}
              <ComboboxCollection>
                {(option) => {
                  const item = (
                    <ComboboxItem
                      key={option.value}
                      value={option}
                      disabled={option.disabled}
                      className={cn("min-h-8 whitespace-normal px-3 py-1.5 leading-snug", option.action && "flex-1")}
                    >
                      {option.badge ? (
                        <span className="flex items-center gap-2">
                          <span>{option.label}</span>
                          <span className="shrink-0 rounded border border-status-success/40 px-1.5 py-0.5 text-app-caption uppercase tracking-wider text-status-success">
                            {option.badge}
                          </span>
                        </span>
                      ) : option.label}
                    </ComboboxItem>
                  );
                  return option.action
                    ? <div key={option.value} className="flex items-center gap-2 pr-2">{item}<div className="shrink-0">{option.action}</div></div>
                    : item;
                }}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
