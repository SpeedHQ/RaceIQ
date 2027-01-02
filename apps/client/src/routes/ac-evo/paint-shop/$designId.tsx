import { createFileRoute } from "@tanstack/react-router";
import { PaintShopEditor } from "@raceiq/paint-shop/ui";

function PaintShopDesignRoute() {
  const { designId } = Route.useParams();
  return (
    <div className="min-w-0 p-4 sm:p-6">
      <PaintShopEditor designId={designId} />
    </div>
  );
}

export const Route = createFileRoute("/ac-evo/paint-shop/$designId")({
  component: PaintShopDesignRoute,
});
