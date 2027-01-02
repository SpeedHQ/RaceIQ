import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { NewPaintLayer, PaintSide } from "../contracts";
import { KIND_LABELS, requestErrorText } from "./labels";
import { newImageLayer, newLayer, type DrawnLayerKind } from "./new-layer";
import { IMAGE_UPLOAD } from "./queries";
import { paintShopApi } from "./rpc";

const DRAWN_KINDS: readonly DrawnLayerKind[] = ["stripe", "shape", "text", "number"];

interface AddLayerBarProps {
  /** The side of the car in view. Absent while there is no car. */
  facing: (() => PaintSide) | undefined;
  disabled: boolean;
  onAdd(layer: NewPaintLayer): void;
}

/** Starts a layer of any kind on the side in view; an image is uploaded first. */
export function AddLayerBar({ facing, disabled, onAdd }: AddLayerBarProps) {
  const idle = disabled || !facing;
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationKey: IMAGE_UPLOAD,
    mutationFn: ({ file }: { file: File; side: PaintSide }) => paintShopApi.uploadImage(file),
    onSuccess: (image, { side }) => onAdd(newImageLayer(image, side)),
  });
  return (
    <div className="space-y-2">
      <div role="group" aria-label={m.paint_shop_add_layer()} className="flex flex-wrap gap-1.5">
        {DRAWN_KINDS.map((kind) => <Button key={kind} variant="app-outline" size="app-md" disabled={idle} onClick={() => { if (facing) onAdd(newLayer(kind, facing())); }}>{KIND_LABELS[kind]()}</Button>)}
        <Button variant="app-outline" size="app-md" disabled={idle || upload.isPending} onClick={() => fileInput.current?.click()}>
          {upload.isPending ? m.paint_shop_uploading() : KIND_LABELS.image()}
        </Button>
      </div>
      <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label={m.paint_shop_choose_image()} className="hidden" onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file && facing) upload.mutate({ file, side: facing() });
      }} />
      {upload.isError && <p role="alert" className="text-app-label text-status-danger">{requestErrorText(upload.error)}</p>}
    </div>
  );
}
