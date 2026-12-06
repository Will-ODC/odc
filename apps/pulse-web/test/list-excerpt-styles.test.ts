import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("declares a two-line clamp and hides overflow on excerpts", () => {
  const css = readFileSync(
    new URL("../src/screens/Browse.css", import.meta.url),
    "utf8",
  );
  const rule = /^\s*\.browse__excerpt\s*\{([^}]*)\}/m.exec(css)?.[1];
  expect(rule).toBeDefined();
  expect(rule).toMatch(/(?:^|;)\s*-webkit-line-clamp\s*:\s*2\s*(?:;|$)/);
  expect(rule).toMatch(/(?:^|;)\s*overflow\s*:\s*hidden\s*(?:;|$)/);
});
