import type { SETTING_INDEX } from "./setting-index";

type IndexedSetting = (typeof SETTING_INDEX)[number];

export const settingRowId = (id: string) => `setting-${id}`;

/** Focuses the row, or the row that brings it up while it is not on the page. */
export function focusSetting({ id, within }: IndexedSetting): boolean {
  const row = document.getElementById(settingRowId(id)) ?? (within ? document.getElementById(settingRowId(within)) : null);
  row?.focus();
  return row !== null;
}
