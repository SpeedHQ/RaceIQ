import { answerRequests, screen } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { TuneForm, type TuneFormData, withDefaults } from "../../ui/tune/form/TuneForm";
import { acEvoSetupEditorAdapter } from "../../ui/setup-tune/ac-evo-setup-editor-adapter";
import { SetupTuneForm, type SetupTuneData } from "../../ui/setup-tune/SetupTuneForm";
import { openPage } from "../support/setups-page";

afterEach(() => mock.restore());

test("a Forza setup needs a name before it can be saved", async () => {
  answerRequests({});
  const saved: TuneFormData[] = [];
  const { user } = await openPage(() => <GameRouteProvider value="fm-2023"><TuneForm title="Create" onSubmit={(data) => saved.push(data)} onCancel={() => {}} isSubmitting={false} /></GameRouteProvider>);
  const save = screen.getByRole<HTMLButtonElement>("button", { name: m.tune_form_button_save_tune() });
  const name = screen.getByLabelText<HTMLInputElement>(m.tune_form_name());
  expect([name.value, save.disabled]).toEqual(["", true]);
  await user.type(name, "Circuit");
  await user.click(save);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ gameId: "fm-2023", name: "Circuit", unitSystem: "metric" });
});

test("renaming a Forza setup keeps every value it had", async () => {
  answerRequests({});
  const saved: TuneFormData[] = [];
  const settings = { ...withDefaults(), brakes: { balance: 47, pressure: 110 } };
  const setup = { name: "Editable", author: "Editor", carId: "2861", category: "wet" as const, description: "Notes", settings };
  const { user } = await openPage(() => <GameRouteProvider value="fm-2023"><TuneForm title="Edit" initialData={setup} onSubmit={(data) => saved.push(data)} onCancel={() => {}} isSubmitting={false} /></GameRouteProvider>);
  const name = screen.getByLabelText(m.tune_form_name());
  await user.clear(name);
  await user.type(name, "Edited");
  await user.click(screen.getByRole("button", { name: m.tune_form_button_save_tune() }));
  expect(saved[0]).toMatchObject({ name: "Edited", author: "Editor", carId: "2861", category: "wet", description: "Notes", settings: { brakes: { balance: 47, pressure: 110 } } });
});

test("ACC tyre clicks land on their own corner of the setup file", async () => {
  answerRequests({});
  const saved: SetupTuneData[] = [];
  const cars = [{ id: "amr_v8", name: "Aston Martin" }];
  const { user } = await openPage(() => <SetupTuneForm gameId="acc" cars={cars} title="Create" onSubmit={(data) => saved.push(data)} onCancel={() => {}} isSubmitting={false} />);
  await user.type(screen.getByLabelText(m.tune_form_name()), "Wet race");
  for (const [corner, clicks] of [["FL", "49"], ["FR", "45"]]) {
    const field = screen.getByRole("spinbutton", { name: `Pressure (clicks) ${corner}` });
    await user.clear(field);
    await user.type(field, clicks!);
  }
  await user.click(screen.getByRole("button", { name: m.setupform_save_setup() }));
  expect(saved[0]).toMatchObject({ gameId: "acc", name: "Wet race", carId: "amr_v8", settings: { basicSetup: { tyres: { tyrePressure: [49, 45, 0, 0] } } } });
});

test("a new AC EVO setup without values asks for a name before it can be saved", async () => {
  answerRequests({});
  const saved: SetupTuneData[] = [];
  const cars = [{ id: "amr_vantage", name: "Aston Martin" }];
  const editor = { adapter: acEvoSetupEditorAdapter, stage: () => null };
  const { user } = await openPage(() => <SetupTuneForm gameId="ac-evo" cars={cars} title="Create" onSubmit={(data) => saved.push(data)} onCancel={() => {}} isSubmitting={false} editor={editor} />);
  await screen.findByRole("dialog", { name: m.setup_editor_settings() });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: m.common_save(), hidden: true }).disabled).toBe(true);
  await user.type(screen.getByLabelText(m.tune_form_name()), "First stint");
  await user.keyboard("{Escape}");
  await user.type(await screen.findByRole("spinbutton", { name: "Wing, front" }), "3");
  await user.click(screen.getByRole("button", { name: m.common_save() }));
  expect(saved[0]).toMatchObject({ gameId: "ac-evo", name: "First stint", carId: "amr_vantage", settings: { frontWing: 3 } });
});
