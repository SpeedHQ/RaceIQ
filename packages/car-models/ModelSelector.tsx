import type { ShrinkLabels } from "./ShrinkDialog";
export interface ModelMessages extends ShrinkLabels {
  model_picker: () => string;
  model_automatic: () => string;
  model_import: () => string;
  model_apply: () => string;
  model_fit: () => string;
  model_guides: () => string;
  model_wheelbase: () => string;
  model_front_track: () => string;
  model_rear_track: () => string;
  model_rotation: () => string;
  model_offset: () => string;
  model_scale: () => string;
  model_top: () => string;
  model_side: () => string;
  model_front: () => string;
  model_file_error: () => string;
  model_save_error: () => string;
  model_no_id: () => string;
  common_cancel: () => string;
  label_importing: () => string;
  spectate_model_unavailable: () => string;
}
