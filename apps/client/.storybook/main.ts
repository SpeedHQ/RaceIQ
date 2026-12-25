import { gameImagesPlugin } from "../game-images.ts";
import { paraglideAlias } from "../paraglide-alias.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StorybookConfig } from "@storybook/react-vite";
import { mergeConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const config: StorybookConfig = {
  stories: ["../src/**/*.stories.@(js|jsx|ts|tsx)"],
  addons: ["storybook/viewport"],
  framework: {
    name: "@storybook/react-vite",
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
        alias: [
          paraglideAlias(path.resolve(__dirname, "../../../packages/client-platform/src/paraglide")),
          { find: "@", replacement: path.resolve(__dirname, "../src") },
          { find: "@shared", replacement: path.resolve(__dirname, "../../../packages/shared") },
        ],
      },
    });
  },
};

export default config;
