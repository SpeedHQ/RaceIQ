import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { NewPaintLayer, PaintSide } from "../contracts";
import { KIND_LABELS, paintErrorText } from "./labels";
import { newImageLayer, newLayer, type DrawnLayerKind } from "./new-layer";
import { PaintRequestError, paintShopApi } from "./rpc";

const DRAWN_KINDS: readonly DrawnLayerKind[] = ["stripe", "shape", "text", "number"];

/** Starts a layer of any kind on `side`; an image is uploaded first. */
export function AddLayerBar({ side, disabled, onAdd }: { side: PaintSide; disabled: boolean; onAdd(layer: NewPaintLayer): void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: paintShopApi.uploadImage,
    onSuccess: (image) => onAdd(newImageLayer(image, side)),
  });
  return (
    <div className="space-y-2">
      <div role="group" aria-label={m.paint_shop_add_layer()} className="flex flex-wrap gap-1.5">
        {DRAWN_KINDS.map((kind) => <Button key={kind} variant="app-outline" size="app-md" disabled={disabled} onClick={() => onAdd(newLayer(kind, side))}>{KIND_LABELS[kind]()}</Button>)}
        <Button variant="app-outline" size="app-md" disabled={disabled || upload.isPending} onClick={() => fileInput.current?.click()}>
          {upload.isPending ? m.paint_shop_uploading() : KIND_LABELS.image()}
        </Button>
      </div>
      <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label={m.paint_shop_choose_image()} className="hidden" onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) upload.mutate(file);
      }} />
      {upload.isError && <p role="alert" className="text-app-label text-status-danger">{paintErrorText(upload.error instanceof PaintRequestError ? upload.error.failure.code : undefined)}</p>}
    </div>
  );
}
