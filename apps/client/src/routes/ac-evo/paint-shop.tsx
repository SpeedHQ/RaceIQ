import { createFileRoute } from "@tanstack/react-router";
import { PaintShopPage } from "@raceiq/paint-shop/ui";
import { parseOptionalIdentityKey } from "@raceiq/frontend-pure/route-search";

function PaintShopRoute() {
  const { car = null, design = null } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div className="min-w-0 p-4 sm:p-6">
      <PaintShopPage
        selection={{ carId: car, designId: design }}
        onSelectionChange={({ carId, designId }) => void navigate({ search: { car: carId ?? undefined, design: designId ?? undefined }, replace: true })}
      />
    </div>
  );
}

export const Route = createFileRoute("/ac-evo/paint-shop")({
  validateSearch: (search: Record<string, unknown>): { car?: string; design?: string } => ({
    car: parseOptionalIdentityKey(search.car),
    design: parseOptionalIdentityKey(search.design),
  }),
  component: PaintShopRoute,
});
