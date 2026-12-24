import type { Preview } from "@storybook/react";
import { createElement } from "react";
import "../src/index.css";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { FeatureHostsProvider } from "../src/features/feature-hosts";

// Storybook exercises every registered simulator regardless of release gating.
initGameAdapters();

// Match the app shell's dark shadcn mode in the Storybook iframe.
document.documentElement.classList.add("dark");

const preview: Preview = {
  // Feature packages read their app host from context; the app mounts these in __root.
  decorators: [(Story) => createElement(FeatureHostsProvider, null, createElement(Story))],
  parameters: {
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    backgrounds: {
      default: "RaceIQ",
      values: [{ name: "RaceIQ", value: "var(--color-app-bg)" }],
    },
    viewport: {
      options: {
        "1080p": {
          name: "1920×1080 (16:9)",
          styles: { width: "1920px", height: "1080px" },
          type: "desktop",
        },
        iphone14: {
          name: "iPhone 14 (390×844)",
          styles: { width: "390px", height: "844px" },
          type: "mobile",
        },
        iphone14Landscape: {
          name: "iPhone 14 Landscape (844×390)",
          styles: { width: "844px", height: "390px" },
          type: "mobile",
        },
        ipadMini: {
          name: "iPad Mini (768×1024)",
          styles: { width: "768px", height: "1024px" },
          type: "tablet",
        },
        ipadLandscape: {
          name: "iPad Landscape (1024×768)",
          styles: { width: "1024px", height: "768px" },
          type: "tablet",
        },
      },
    },
  },
};

export default preview;
