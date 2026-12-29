import { createElement, type ReactNode } from "react";
import * as server from "react-dom/server";
import { ControlLabelsHost } from "../../src/features/control-labels-host";

/** Renders like the app does, with the translated text that shared controls read from context. */
export function renderToStaticMarkup(element: ReactNode): string {
  return server.renderToStaticMarkup(createElement(ControlLabelsHost, null, element));
}
