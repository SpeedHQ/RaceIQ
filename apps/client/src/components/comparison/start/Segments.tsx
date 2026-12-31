import { FOCUS } from "@/components/logbook/styles";

/** A row of choices of which one is on. */
export function Segments<Value extends string>({ label, value, options, onChange, className }: {
  label: string;
  value: Value;
  options: readonly (readonly [Value, string])[];
  onChange: (value: Value) => void;
  className: string;
}) {
  return (
    <div role="group" aria-label={label} className={`flex shrink-0 rounded-full p-[3px] text-app-detail ${className}`}>
      {options.map(([option, text]) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}
          className={`h-full cursor-pointer rounded-full px-3 font-medium whitespace-nowrap ${FOCUS} ${option === value ? "bg-app-selected text-app-text" : "text-app-text-secondary hover:text-app-text"}`}>{text}</button>
      ))}
    </div>
  );
}
