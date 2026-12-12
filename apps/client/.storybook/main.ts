import { gameImagesPlugin } from "../game-images.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StorybookConfig } from "@storybook/tanstack-react";
import { mergeConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const config: StorybookConfig = {
  stories: ["../src/**/*.stories.@(js|jsx|ts|tsx)"],
  addons: [],
  framework: {
    name: "@storybook/tanstack-react",
    options: {},
  },
  typescript: {
    reactDocgen: false,
  },
  viteFinal(config) {
    return mergeConfig(config, {
      envDir: path.resolve(__dirname, "../../.."),
      envPrefix: ["VITE_", "RACEIQ_"],
      plugins: [gameImagesPlugin()],
      resolve: {
        alias: {
          "@": path.resolve(__dirname, "../src"),
          "@shared": path.resolve(__dirname, "../../../packages/shared"),
        },
      },
    });
  },
};

export default config;
