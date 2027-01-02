import { formatTyreCompound } from "@raceiq/shared/racing/laps/tyre-compound";

const COMPOUND_COLORS: Readonly<Record<string, string>> = {
  soft: "var(--brand-f1-compound-soft)",
  medium: "var(--brand-f1-compound-medium)",
  hard: "var(--brand-f1-compound-hard)",
  inter: "var(--brand-f1-compound-inter)",
  wet: "var(--brand-f1-compound-wet)",
};

/** `name` is the compound in the user's language; the letter stays the one painted on the tire. */
export function TyreCompoundIcon({ compound, name }: { compound: string; name?: string }) {
  const label = formatTyreCompound(compound);
  const color = COMPOUND_COLORS[compound.toLowerCase().split(/[_\s]/)[0] ?? ""] ?? "currentColor";
  return (
    <svg role="img" aria-label={name ?? label} viewBox="0 0 20 20" className="inline-block size-5 shrink-0 align-middle text-app-text-muted">
      <title>{name ?? label}</title>
      <circle cx="10" cy="10" r="8" fill="none" stroke={color} strokeWidth="3" />
      <text x="10" y="10" textAnchor="middle" dominantBaseline="central" fontSize="9" fill="currentColor" className="font-bold text-app-text">
        {label.charAt(0)}
      </text>
    </svg>
  );
}
