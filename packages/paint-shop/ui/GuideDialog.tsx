import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";

const STEPS = [
  { title: m.paint_shop_guide_car_title, text: m.paint_shop_guide_car },
  { title: m.paint_shop_guide_paint_title, text: () => m.paint_shop_guide_paint({ new_design: m.paint_shop_new_design() }) },
  { title: m.paint_shop_guide_save_title, text: m.paint_shop_guide_save },
  { title: m.paint_shop_guide_export_title, text: () => m.paint_shop_guide_export({ use_in_game: m.paint_shop_export_open(), export: m.paint_shop_export_start() }) },
  { title: m.paint_shop_guide_drive_title, text: m.paint_shop_guide_drive },
];

/** The steps from a car in the game to that car wearing a design in the game. */
export function GuideDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.paint_shop_guide_title()}</DialogTitle>
        </DialogHeader>
        <ol className="space-y-4">
          {STEPS.map(({ title, text }, index) => (
            <li key={index} className="flex gap-3">
              <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-app-card-raised text-app-subtext font-semibold text-app-text">{index + 1}</span>
              <div className="min-w-0 pt-0.5">
                <h3 className="text-app-body font-semibold text-app-text">{title()}</h3>
                <p className="text-app-subtext text-app-text-secondary">{text()}</p>
              </div>
            </li>
          ))}
        </ol>
        <DialogDescription>{m.paint_shop_guide_limit()}</DialogDescription>
      </DialogContent>
    </Dialog>
  );
}
