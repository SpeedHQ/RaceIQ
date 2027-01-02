import { always, extract } from "@antithesishq/bombadil";
import type { State } from "@antithesishq/bombadil/browser";
import { defaultActions } from "@antithesishq/bombadil/browser/defaults";

export * from "@antithesishq/bombadil/browser/defaults/properties";

const LEAVES_THE_APP = /delete|remove|reset|clear|update|install|download|export|import|browse|folder|upload|sign ?in|log ?in|connect|api key|purchase|donate|discord|shut ?down|restart|send|generate|ask|password|subscribe/i;
// These labels are English, so the app must stay in English.
const LANGUAGE = /language/i;
const DEVELOPER_TOOLS = /devtools|^dev(elopment| server)?$/i;
const DEVELOPER_PAGE = /^(https?:\/\/[^/]+)?\/dev(\/|$)/;

export const safeActions = defaultActions.filter((action) => {
  if (typeof action === "string") return true;
  if ("SetFileInputFiles" in action) return false;
  const target = "Click" in action ? action.Click.fingerprint : "DoubleClick" in action ? action.DoubleClick.fingerprint : undefined;
  if (!target) return true;
  if (DEVELOPER_PAGE.test(target.href ?? "") || DEVELOPER_TOOLS.test((target.accessibleName ?? "").trim())) return false;
  const label = [target.accessibleName, target.textContent, target.testId, target.href].filter(Boolean).join(" ");
  return !LEAVES_THE_APP.test(label) && !LANGUAGE.test(label);
});

const brokenValue = extract((state: State) =>
  (state.document.body?.innerText ?? "").match(/.{0,40}\b(NaN|undefined|\[object Object\]|Infinity)\b.{0,40}/)?.[0] ?? null);

export const noBrokenValuesShown = always(() => brokenValue.current === null);
