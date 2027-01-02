import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { PaintRequestError } from "./rpc";
import type { PaintWarning, NewPaintLayer, PaintErrorCode, PaintFinish, PaintSide, Placement } from "../contracts";

export const SIDE_LABELS: Record<PaintSide, () => string> = {
  left: m.paint_shop_side_left, right: m.paint_shop_side_right, top: m.paint_shop_side_top, front: m.paint_shop_side_front, rear: m.paint_shop_side_rear,
};

export const FINISH_LABELS: Record<PaintFinish, () => string> = {
  gloss: m.paint_shop_finish_gloss, satin: m.paint_shop_finish_satin, matte: m.paint_shop_finish_matte,
  metallic: m.paint_shop_finish_metallic, chrome: m.paint_shop_finish_chrome,
};

export const MIRROR_LABELS: Record<Placement["mirror"], () => string> = {
  none: m.paint_shop_mirror_none, exact: m.paint_shop_mirror_exact, readable: m.paint_shop_mirror_readable,
};

export const SHAPE_LABELS: Record<Extract<NewPaintLayer, { kind: "shape" }>["shape"], () => string> = {
  rectangle: m.paint_shop_shape_rectangle, ellipse: m.paint_shop_shape_ellipse, triangle: m.paint_shop_shape_triangle, chevron: m.paint_shop_shape_chevron,
};

export const KIND_LABELS: Record<NewPaintLayer["kind"], () => string> = {
  stripe: m.paint_shop_layer_stripe, shape: m.paint_shop_layer_shape, text: m.paint_shop_layer_text,
  number: m.paint_shop_layer_number, image: m.paint_shop_layer_image,
};

const ERROR_LABELS: Record<PaintErrorCode, () => string> = {
  design_not_found: m.paint_shop_error_design_not_found,
  layer_not_found: m.paint_shop_error_layer_not_found,
  asset_not_found: m.paint_shop_error_asset_not_found,
  stale_revision: m.paint_shop_notice_adopted,
  misses_car: m.paint_shop_error_misses_car,
  invalid_change: m.paint_shop_error_invalid_change,
  nothing_to_undo: m.paint_shop_error_nothing_to_undo,
  car_unavailable: m.paint_shop_car_missing,
  car_not_paintable: m.paint_shop_car_unsupported,
  unsupported_image: m.paint_shop_error_unsupported_image,
  saved_car_not_found: m.paint_shop_error_saved_car_not_found,
  car_takes_no_livery: m.paint_shop_error_car_takes_no_livery,
  export_failed: m.paint_shop_error_export_failed,
};

export const WARNING_LABELS: Record<PaintWarning, () => string> = {
  mostly_off_body: m.paint_shop_warning_mostly_off_body,
  livery_repeats: m.paint_shop_warning_livery_repeats,
};

export const paintErrorText = (code: PaintErrorCode | undefined) => (code && ERROR_LABELS[code] ? ERROR_LABELS[code]() : m.paint_shop_error_failed());

export const requestErrorText = (error: Error) => paintErrorText(error instanceof PaintRequestError ? error.failure.code : undefined);

/** "Today" and "Yesterday", else the day. */
export function paintedOn(updatedAt: string): string {
  const locale = getLocale();
  const date = new Date(updatedAt);
  const today = new Date();
  const days = Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return m.home_period_today();
  if (days === 1) return m.logbook_yesterday();
  const year = date.getFullYear() === today.getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString(locale === "en" ? "en-GB" : locale, { day: "numeric", month: "long", year });
}
