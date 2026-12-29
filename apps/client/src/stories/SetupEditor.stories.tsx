import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { expect, fn } from "storybook/test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { acEvoSetupEditorAdapter, LmuSetupEditPage, SetupTuneForm, type SetupStageProps } from "@raceiq/setups/ui";
import { SetupCarStage } from "@/components/setup/SetupCarStage";
import { useStoryApi } from "./story-api";

const LMU_FILE = `VehicleClassSetting="ELMS2025 Ginetta_G61LTP3_Evo LMP3"
//VEH=Vehicles/Ginetta_G61Evo_2025/1.05/4_25_DKR.VEH

[GENERAL]
FuelSetting=95//100.0L (46.5 laps)

[FRONTWING]
FWSetting=0//Standard

[REARWING]
RWSetting=7//8.5 deg

[BODYAERO]
BrakeDuctSetting=1//33%
BrakeDuctRearSetting=0//Open

[SUSPENSION]
FrontAntiSwaySetting=5//5
RearAntiSwaySetting=2//2
FrontToeInSetting=8//-0.00 deg
RearToeInSetting=9//0.30 deg

[FRONTLEFT]
CamberSetting=17//-2.4 deg
PressureSetting=3//150 kPa

[FRONTRIGHT]
CamberSetting=17//-2.4 deg
PressureSetting=3//150 kPa

[REARLEFT]
CamberSetting=24//-1.6 deg
PressureSetting=2//130 kPa

[REARRIGHT]
CamberSetting=24//-1.6 deg
PressureSetting=2//130 kPa
`;

const PlaceholderStage = ({ parts }: SetupStageProps) => <div className="grid h-full place-items-center text-app-text-muted">{parts.join(", ")}</div>;

function StoryPage({ children }: { children: ReactNode }) {
  useStoryApi(() => ({
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/lmu/setup-content") return Response.json({ path: "Fuji/quali.svm", fileName: "SECTORFLOW_DRY_LMP3DKR_FUJ_0904_V2_Q.svm", contentBase64: btoa(LMU_FILE), sha256: "story" });
      if (pathname === "/api/lmu/setups") return Response.json({ baseDir: null, tracks: [], files: [], error: null });
      if (pathname === "/api/tracks") return Response.json([]);
      if (pathname === "/api/replay/evo-scene/car.glb") return Response.json({ error: "Car not installed" }, { status: 404 });
      return Response.json({ error: "Not part of this story" }, { status: 503 });
    },
  }));
  const [queryClient] = useState(() => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
    return client;
  });
  return <QueryClientProvider client={queryClient}><div className="h-screen bg-app-bg text-app-text">{children}</div></QueryClientProvider>;
}

function LmuEditor() {
  const [router] = useState(() => createRouter({
    routeTree: createRootRoute({ component: () => <LmuSetupEditPage path="Fuji/quali.svm" stage={PlaceholderStage} /> }),
    history: createMemoryHistory(),
  }));
  return <RouterProvider router={router as never} />;
}

const meta = {
  component: SetupTuneForm,
  args: {
    gameId: "ac-evo",
    title: "Edit",
    cars: [{ id: "ks_aston_martin_vantage_gt3_evo", name: "Aston Martin Vantage GT3 Evo" }],
    initialData: {
      name: "brands_hatch-v1.1-more-fwing-more-rwing",
      author: "Driver",
      carId: "ks_aston_martin_vantage_gt3_evo",
      trackId: null,
      category: "race",
      description: "",
      settings: {
        frontWing: 3, rearWing: 8, frontRideHeight: 90, rearRideHeight: 130,
        frontLeftTyrePressure: 25, frontRightTyrePressure: 25.5, rearLeftTyrePressure: 23.5, rearRightTyrePressure: 24,
        frontCamber: -3.5, rearCamber: -3.5, frontToe: -0.2, rearToe: -0.02, tc: 2, abs: 5, fuel: 51,
      },
    },
    isSubmitting: false,
    onSubmit: fn(),
    onCancel: fn(),
    editor: { adapter: acEvoSetupEditorAdapter, stage: PlaceholderStage },
  },
  parameters: { layout: "fullscreen" },
  decorators: [(StoryView) => <StoryPage><StoryView /></StoryPage>],
} satisfies Meta<typeof SetupTuneForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AcEvo: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Raise Wing, rear" }));
    await expect(canvas.getByRole("spinbutton", { name: "Wing, rear" })).toHaveValue(9);
    await expect(canvas.getByRole("heading", { name: "Wing, rear" })).toBeVisible();
  },
};

export const LeMansUltimate: Story = {
  render: () => <LmuEditor />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Raise Wing, rear" }));
    await expect(canvas.getByRole("button", { name: "Save" })).toBeEnabled();
    await expect(canvas.getByRole("region", { name: "Changes" })).toHaveTextContent("8 (+1)");
  },
};

export const CarNotInstalled: Story = {
  args: { editor: { adapter: acEvoSetupEditorAdapter, stage: SetupCarStage } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/This car isn't in your Assetto Corsa EVO install/, {}, { timeout: 20_000 })).toBeVisible();
  },
};

export const NewSetup: Story = { args: { initialData: undefined } };
