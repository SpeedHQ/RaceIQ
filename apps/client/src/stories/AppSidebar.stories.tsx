import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { useState } from "react";
import { AppSidebar } from "../components/AppSidebar";

function SidebarAt({ path, mobile = false }: { path: string; mobile?: boolean }) {
  const [router] = useState(() =>
    createRouter({
      history: createMemoryHistory({ initialEntries: [path] }),
      routeTree: createRootRoute({
        component: () => (
          <div className="h-screen bg-app-bg">
            <AppSidebar
              connected
              forzaReceiving={false}
              hiddenGames={[]}
              mobile={mobile}
              onOpenSettings={() => undefined}
              onShowUpdate={() => undefined}
              packetsPerSec={0}
              updateAvailable={false}
            />
          </div>
        ),
        notFoundComponent: () => null,
      }),
    }),
  );
  return <RouterProvider router={router} />;
}

const meta = {
  title: "App/Sidebar",
  component: SidebarAt,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SidebarAt>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Games: Story = { args: { path: "/" } };
export const GamePages: Story = { args: { path: "/acc" } };
export const Mobile: Story = { args: { path: "/lmu/setups", mobile: true } };
