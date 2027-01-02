import type { QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { DesignSession, DesignView } from "./design-session";
import type { PaintStage } from "./painter/paint-stage";
import { IMAGE_UPLOAD, loadLayerImages, refreshGallery } from "./queries";
import { isAnswering, paintShopApi } from "./rpc";

/** How long the paint must rest, so a run of AI edits is photographed once. */
const SETTLE_MS = 500;
/** How often an editor the driver left looks for paint still being added. */
const LEFT_POLL_MS = 1500;

/** Keeps the gallery's picture of one open design current. A picture that cannot be taken or sent never disturbs editing. */
export function createGalleryPicture(session: DesignSession, queryClient: QueryClient) {
  const opened = session.read().saved.revision;
  let pictured: number | undefined;
  let last = Promise.resolve();

  const update = async (stage: PaintStage) => {
    const { id, revision, document } = session.read().saved;
    if (revision === pictured) return;
    const images = await loadLayerImages(queryClient, document);
    if (session.read().document !== document) return;
    stage.show(document, images);
    const picture = await stage.snapshot();
    if (!picture) return;
    await paintShopApi.savePicture(id, revision, picture);
    pictured = revision;
    void refreshGallery(queryClient);
  };
  const send = (stage: PaintStage): Promise<void> => {
    last = last.then(() => update(stage)).catch(() => {});
    return last;
  };
  const uploading = () => queryClient.isMutating({ mutationKey: IMAGE_UPLOAD }) > 0;
  const answering = () => isAnswering(session.read().saved.id).catch(() => false);

  return {
    send,
    /** The paint changed since the design was opened, so the gallery needs a picture even if the car never showed. */
    outdated: () => {
      const { saved, document } = session.read();
      return saved.revision !== opened || document !== saved.document || uploading();
    },
    /** Saves and photographs what the driver left behind, until the AI and uploads have added their last paint. The stage must live until this settles. */
    async finish(stage: PaintStage): Promise<void> {
      for (let busy = true; busy;) {
        busy = uploading() || await answering();
        await session.whenIdle();
        await session.reload().catch(() => {});
        await send(stage);
        if (busy) await new Promise((resolve) => setTimeout(resolve, LEFT_POLL_MS));
      }
    },
  };
}

export type GalleryPicture = ReturnType<typeof createGalleryPicture>;

/** Takes the picture once the car wears the saved design, and again after each saved revision. */
export function useGalleryPicture(picture: GalleryPicture, stage: PaintStage | undefined, { saved, document }: DesignView): void {
  const { revision } = saved;
  const settled = document === saved.document;
  useEffect(() => {
    if (!stage || !settled) return;
    const timer = setTimeout(() => void picture.send(stage), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [picture, stage, settled, revision]);
}
