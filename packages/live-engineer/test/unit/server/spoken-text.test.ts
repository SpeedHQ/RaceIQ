import { expect, test } from "bun:test";
import { spokenText } from "../../../server/spoken-text";

test.each([
  ["Your lap is 76.145s.", "Your lap is one minute sixteen point one four five seconds."],
  ["Lap #2 (76.002s), at +0.202 s.", "Lap 2 (one minute sixteen point zero zero two seconds), at plus zero point two zero two seconds."],
  ["S2 is after T1.", "S two is after turn one."],
  ["between 1097m and 1122m", "between one thousand ninety-seven metres and one thousand one hundred twenty-two metres"],
  ["187.6 to 193 km/h", "one hundred eighty-seven point six to one hundred ninety-three kilometres an hour"],
  ["187.6–193 km/h through T3-T4", "one hundred eighty-seven point six to one hundred ninety-three kilometres an hour through turn three to 4"],
  ["T4 (-0.199 s)", "turn four (minus zero point one nine nine seconds)"],
  ["1:16.145 on 1 bar, 60s, 1,097 m", "one minute sixteen point one four five seconds on one bar, one minute, one thousand ninety-seven metres"],
])("spells telemetry notation in English: %s", (written, spoken) => {
  expect(spokenText(written, "en")).toBe(spoken);
});

test("leaves names, plain counts, dates, ratios and versions alone", () => {
  const text = "The 911 GT3 in F1 25 had 6 zones on 2026-12-23, a 3:10 ratio, v1.2.3 and mid-2 speed.";
  expect(spokenText(text, "en")).toBe(text);
});

test.each([
  ["de", "Kurve eins, null Komma zwei Sekunden, eintausendsiebenundneunzig Meter"],
  ["fr", "virage un, zéro virgule deux secondes, mille quatre-vingt-dix-sept mètres"],
  ["it", "curva uno, zero virgola due secondi, mille novantasette metri"],
  ["es", "curva uno, cero coma dos segundos, mil noventa y siete metros"],
  ["pt", "curva um, zero vírgula dois segundos, mil noventa e sete metros"],
  ["nl", "bocht één, nul komma twee seconden, duizend zevenennegentig meter"],
] as const)("spells telemetry notation in %s, with either decimal separator", (language, spoken) => {
  expect(spokenText("T1, 0.2 s, 1097 m", language)).toBe(spoken);
  expect(spokenText("T1, 0,2 s, 1097 m", language)).toBe(spoken);
});
