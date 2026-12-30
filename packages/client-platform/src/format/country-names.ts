import { getLocale } from "@raceiq/client-platform/runtime";

const REGION_CODES: Record<string, string> = {
  ARE: "AE", AUS: "AU", AUT: "AT", AZE: "AZ", BEL: "BE", BHR: "BH", BRA: "BR", CAN: "CA", CHN: "CN",
  DEU: "DE", ESP: "ES", FRA: "FR", GBR: "GB", GER: "DE", HUN: "HU", ITA: "IT", JPN: "JP", MCO: "MC",
  MEX: "MX", NED: "NL", NLD: "NL", PRT: "PT", QAT: "QA", RSA: "ZA", RUS: "RU", SAU: "SA", SGP: "SG",
  UAE: "AE", UK: "GB", USA: "US", VNM: "VN",
};

/** Catalogs carry two-letter codes, three-letter codes, sporting codes or full names. */
export function countryName(country: string): string {
  const code = country.toUpperCase();
  const region = REGION_CODES[code] ?? (code.length === 2 ? code : undefined);
  if (!region) return country;
  return new Intl.DisplayNames(getLocale(), { type: "region" }).of(region) ?? country;
}
