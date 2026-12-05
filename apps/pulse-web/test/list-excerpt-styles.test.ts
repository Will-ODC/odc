import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("clamps excerpts to two lines, wraps long words and isolates direction with token-based styling", () => {
  const css = readFileSync(
    new URL("../src/screens/Browse.css", import.meta.url),
    "utf8",
  );
  const rule = /\.browse__excerpt\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(rule?.trim().split(/;\s*/).filter(Boolean).sort()).toEqual([
    "-webkit-box-orient: vertical",
    "-webkit-line-clamp: 2",
    "color: var(--ink-soft)",
    "display: -webkit-box",
    "font-size: var(--t-small)",
    "line-clamp: 2",
    "line-height: 1.5",
    "margin: calc(var(--step) / 2) 0 0",
    "overflow-wrap: anywhere",
    "overflow: hidden",
    "unicode-bidi: isolate",
  ]);
});
