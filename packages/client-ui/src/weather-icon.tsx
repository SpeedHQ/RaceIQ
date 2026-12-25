const WEATHER_ICONS: Record<number, string> = {
  0: "\u2600\uFE0F",
  1: "\u26C5",
  2: "\u2601\uFE0F",
  3: "\uD83C\uDF27\uFE0F",
  4: "\uD83C\uDF27\uFE0F",
  5: "\u26C8\uFE0F",
};

export function WeatherIcon({ weather }: { weather: number | undefined }) {
  return <span aria-hidden className="text-sm leading-none">{weather == null ? "\u2601\uFE0F" : WEATHER_ICONS[weather] ?? "\u2601\uFE0F"}</span>;
}
