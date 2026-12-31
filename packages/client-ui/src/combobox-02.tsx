"use client";

import { m } from "@raceiq/client-platform/messages";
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
} from "./combobox";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { useControlLabels } from "./control-labels";

interface Combobox02Option {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
  /** Short tag shown after the label in the list, e.g. "Recommended". */
  badge?: string;
  /** Control beside the option that stays usable when the option is disabled. */
  action?: ReactNode;
}

interface Combobox02Props {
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

function withFallbackOption(options: Combobox02Option[], value: string, fallbackLabel: string | undefined): Combobox02Option[] {
  if (!value || options.some((option) => option.value === value) || !fallbackLabel) return options;
  return [...options, { value, label: fallbackLabel }];
}

function controlledInputValue(open: boolean, search: string, selected: Combobox02Option | null): string {
  if (open) return search;
  return selected?.label ?? "";
}

function isOption(option: Combobox02Option | OptionGroup | null): option is Combobox02Option {
  return option !== null && "value" in option && !("items" in option);
}

function renderOption(option: Combobox02Option) {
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
}

function OptionsPopup({ groups, header, listLabel, emptyLabel }: { groups: OptionGroup[]; header: ReactNode; listLabel: string; emptyLabel: ReactNode }) {
  return (
    <ComboboxContent className="border border-app-border-input bg-app-surface-alt text-app-text shadow-lg">
      {header && <div className="border-b border-app-border-input p-2">{header}</div>}
      <ComboboxEmpty>{emptyLabel}</ComboboxEmpty>
      <ComboboxList aria-label={listLabel}>
        {(group) => (
          <ComboboxGroup key={`${group.value}-${groups.indexOf(group)}`} items={group.items}>
            {group.value && <ComboboxLabel className="border-t border-app-border-input bg-app-surface px-3 py-1 text-app-text-muted first:border-t-0">{group.value}</ComboboxLabel>}
            <ComboboxCollection>
              {renderOption}
            </ComboboxCollection>
          </ComboboxGroup>
        )}
      </ComboboxList>
    </ComboboxContent>
  );
}

interface OptionsInputProps {
  id: string | undefined;
  ariaLabel: string;
  ariaInvalid: boolean | undefined;
  ariaDescribedBy: string | undefined;
  disabled: boolean;
  placeholder: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className: string;
}

function OptionsInput({ id, ariaLabel, ariaInvalid, ariaDescribedBy, disabled, placeholder, open, onOpenChange, className }: OptionsInputProps) {
  const focusClass = "[&:has([data-slot=input-group-control]:focus-visible)]:border-app-accent";
  return (
    <ComboboxInput
      id={id}
      aria-label={ariaLabel}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      disabled={disabled}
      placeholder={placeholder}
      showTrigger={false}
      onClick={() => onOpenChange(true)}
      className={cn("w-full border-app-border-input bg-transparent dark:bg-transparent [&_[data-slot=input-group-control]]:pr-8", focusClass, className)}
    >
      <button
        type="button"
        aria-label={open ? m.options_hide() : m.options_show()}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => onOpenChange(!open)}
        className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-app-text-muted hover:text-app-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-app-accent"
      >
        <ChevronDownIcon aria-hidden="true" className="size-4" />
      </button>
    </ComboboxInput>
  );
}

function useOptionGroups(options: Combobox02Option[], value: string, fallbackLabel: string | undefined) {
  const optionsWithFallback = useMemo(() => withFallbackOption(options, value, fallbackLabel), [fallbackLabel, options, value]);
  const groups = useMemo(() => groupOptions(optionsWithFallback), [optionsWithFallback]);
  const selectedOption = optionsWithFallback.find((option) => option.value === value) ?? null;
  return { groups, selectedOption };
}

function useOpenSearch(clearOnOpen: boolean, selected: Combobox02Option | null, onChange: (value: string) => void) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen && clearOnOpen) setSearch("");
    setOpen(nextOpen);
  }
  function handleValueChange(option: Combobox02Option | OptionGroup | null) {
    if (!isOption(option)) return;
    onChange(option.value);
    setOpen(false);
  }
  return {
    open,
    handleValueChange,
    handleOpenChange,
    hidePlaceholder: clearOnOpen && open,
    inputValue: clearOnOpen ? controlledInputValue(open, search, selected) : undefined,
    onInputValueChange: clearOnOpen ? setSearch : undefined,
  };
}

export function Combobox02({
  id,
  value,
  onChange,
  options,
  placeholder,
  ariaLabel,
  disabled = false,
  className = "w-full max-w-xs",
  fallbackLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  popupHeader,
  clearOnOpen = false,
}: Combobox02Props) {
  const labels = useControlLabels();
  const prompt = placeholder ?? labels.search();
  const { groups, selectedOption } = useOptionGroups(options, value, fallbackLabel);
  const { open, handleValueChange, handleOpenChange, hidePlaceholder, inputValue, onInputValueChange } = useOpenSearch(clearOnOpen, selectedOption, onChange);

  return (
    <Combobox
      open={open}
      onOpenChange={handleOpenChange}
      openOnInputClick
      items={groups}
      value={selectedOption}
      inputValue={inputValue}
      onInputValueChange={onInputValueChange}
      disabled={disabled}
      onValueChange={handleValueChange}
    >
      <OptionsInput
        id={id}
        ariaLabel={ariaLabel ?? prompt}
        ariaInvalid={ariaInvalid}
        ariaDescribedBy={ariaDescribedBy}
        disabled={disabled}
        placeholder={hidePlaceholder ? "" : prompt}
        open={open}
        onOpenChange={handleOpenChange}
        className={className}
      />
      <OptionsPopup groups={groups} header={popupHeader} listLabel={prompt} emptyLabel={labels.noResults()} />
    </Combobox>
  );
}
