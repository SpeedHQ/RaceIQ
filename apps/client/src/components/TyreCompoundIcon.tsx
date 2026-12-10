import { formatTyreCompound } from "@raceiq/shared/racing/laps/tyre-compound";

const COMPOUND_COLORS: Readonly<Record<string, string>> = {
  soft: "var(--brand-f1-compound-soft)",
  medium: "var(--brand-f1-compound-medium)",
  hard: "var(--brand-f1-compound-hard)",
  inter: "var(--brand-f1-compound-inter)",
  wet: "var(--brand-f1-compound-wet)",
};

export function TyreCompoundIcon({ compound }: { compound: string }) {
  const label = formatTyreCompound(compound);
  const color = COMPOUND_COLORS[compound.toLowerCase().split(/[_\s]/)[0] ?? ""] ?? "currentColor";
  return (
    <svg role="img" aria-label={label} viewBox="0 0 20 20" className="inline-block size-5 shrink-0 align-middle text-app-text-muted">
      <title>{label}</title>
      <circle cx="10" cy="10" r="8" fill="none" stroke={color} strokeWidth="3" />
      <text x="10" y="10" textAnchor="middle" dominantBaseline="central" fontSize="9" fontWeight="700" fill="currentColor" className="text-app-text">
        {label.charAt(0)}
      </text>
    </svg>
  );
}
