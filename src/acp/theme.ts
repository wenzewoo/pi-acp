/**
 * Theme stub for extensions bound outside the TUI.
 *
 * Extensions call `ctx.ui.theme` for colors; over ACP there is no terminal to
 * color, so every lookup returns its input unchanged.
 */

import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

export function stubTheme(): ExtensionUIContext["theme"] {
  const identity = (_: unknown, text?: string): string =>
    typeof text === "string" ? text : String(_);
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "name") return "acp";
        if (prop === "getColorMode") return () => "256color";
        if (prop === "getThinkingBorderColor" || prop === "getBashModeBorderColor")
          return () => (s: string) => s;
        if (prop === "getFgAnsi" || prop === "getBgAnsi") return () => "";
        return identity;
      },
    },
  ) as ExtensionUIContext["theme"];
}
