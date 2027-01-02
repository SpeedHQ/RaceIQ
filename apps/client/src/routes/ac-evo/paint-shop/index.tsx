import { createFileRoute } from "@tanstack/react-router";
import { PaintShopGallery } from "@raceiq/paint-shop/ui";

export const Route = createFileRoute("/ac-evo/paint-shop/")({
  component: () => (
    <div className="min-w-0 p-4 sm:p-6">
      <PaintShopGallery />
    </div>
  ),
});
