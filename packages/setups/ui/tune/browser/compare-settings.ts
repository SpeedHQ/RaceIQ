import type { SetupSetting, SetupSettingGroup } from "./types";

interface ComparedSetting {
  key: string;
  label: string;
  /** Set when every setup states this setting in the same unit. */
  unit?: string;
  helpId?: string;
  /** One value per setup; null where the setup lacks the setting. */
  values: (string | null)[];
  /** Per setup: nothing to notice, because it equals the first setup. */
  same: boolean[];
  different: boolean;
  /** Second minus first, only for two setups with different numbers. */
  delta: string | null;
}

interface ComparedGroup {
  title: string;
  rows: ComparedSetting[];
}

export interface SetupComparison {
  groups: ComparedGroup[];
  settingCount: number;
  differenceCount: number;
}

const NUMBER = /^([+-]?\d+(?:\.(\d+))?)([%°]?)$/;

function readNumber(value: string) {
  const match = NUMBER.exec(value);
  return match ? { amount: Number(match[1]), decimals: match[2]?.length ?? 0, suffix: match[3]! } : null;
}

function equalSettings(a: SetupSetting | undefined, b: SetupSetting | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.unit !== b.unit) return false;
  if (a.value === b.value) return true;
  const [x, y] = [readNumber(a.value), readNumber(b.value)];
  return x !== null && y !== null && x.suffix === y.suffix && x.amount === y.amount;
}

function signedAmount(amount: number, decimals: number): string {
  return `${amount > 0 ? "+" : "\u2212"}${Math.abs(amount).toFixed(decimals)}`;
}

function difference(settings: readonly (SetupSetting | undefined)[]): string | null {
  const [a, b, ...rest] = settings;
  if (!a || !b || rest.length > 0 || equalSettings(a, b) || a.unit !== b.unit) return null;
  const [x, y] = [readNumber(a.value), readNumber(b.value)];
  if (!x || !y || x.suffix !== y.suffix) return null;
  return signedAmount(y.amount - x.amount, Math.max(x.decimals, y.decimals));
}

function compareSetting(key: string, settings: readonly (SetupSetting | undefined)[]): ComparedSetting {
  const present = settings.filter((setting) => setting !== undefined);
  const first = settings[0];
  const sharedUnit = present.every(({ unit }) => unit === present[0]!.unit);
  const equalsFirst = settings.map((setting) => equalSettings(first, setting));
  const different = equalsFirst.includes(false);
  return {
    key,
    label: present[0]!.label,
    ...(sharedUnit && present[0]!.unit ? { unit: present[0]!.unit } : {}),
    ...(present[0]!.helpId ? { helpId: present[0]!.helpId } : {}),
    values: settings.map((setting) => setting ? (sharedUnit || !setting.unit ? setting.value : `${setting.value} ${setting.unit}`) : null),
    same: equalsFirst.map((equal, index) => index === 0 ? !different : equal),
    different,
    delta: difference(settings),
  };
}

/** Lines up the settings of several setups by group and name. */
export function compareSettings(setups: readonly (readonly SetupSettingGroup[])[]): SetupComparison {
  const groups = new Map<string, Map<string, (SetupSetting | undefined)[]>>();
  setups.forEach((setup, index) => {
    for (const { title, rows } of setup) {
      const settings = groups.get(title) ?? new Map<string, (SetupSetting | undefined)[]>();
      groups.set(title, settings);
      const repeats = new Map<string, number>();
      for (const row of rows) {
        const repeat = repeats.get(row.label) ?? 0;
        repeats.set(row.label, repeat + 1);
        const key = `${row.label}:${repeat}`;
        const values = settings.get(key) ?? setups.map(() => undefined);
        values[index] = row;
        settings.set(key, values);
      }
    }
  });
  const compared = [...groups].map(([title, settings]) => ({ title, rows: [...settings].map(([key, values]) => compareSetting(key, values)) }));
  const rows = compared.flatMap((group) => group.rows);
  return { groups: compared, settingCount: rows.length, differenceCount: rows.filter(({ different }) => different).length };
}
