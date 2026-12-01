import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// jsdom cannot pan, scroll or animate; retain the rules that do so (#554).
const css = readFileSync(
  new URL("../src/screens/Conversation.css", import.meta.url),
  "utf8",
);

it("leaves panning and zoom to the browser: the swipe sets no touch-action", () => {
  expect(css).not.toContain("touch-action");
});

it("slides a loaded question in briefly, and not at all under reduced motion", () => {
  expect(css).toMatch(
    /\.conversation__question \.conversation__arrive \{\s*animation: question-arrive var\(--motion-quick\) ease-out;/,
  );
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.conversation__question \.conversation__arrive,\s*\.conversation__main--back\s+\.conversation__question\s+\.conversation__arrive \{\s*animation: none;/,
  );
  // "Loading…" sits outside .conversation__question: no slide. The column
  // itself never moves, so the posted notice in it stays put (#500).
  expect(css).not.toMatch(/(^|\})\s*\.conversation__arrive \{\s*animation/);
  expect(css).not.toMatch(/\.conversation__column \{\s*animation/);
});

it("fades a question in, without the slide, when Back reached it (#560)", () => {
  expect(css).toMatch(
    /\.conversation__main--back\s+\.conversation__question\s+\.conversation__arrive \{\s*animation-name: question-return;/,
  );
  const fade = /@keyframes question-return \{([^@]*?)\n\}/.exec(css)?.[1];
  expect(fade).toContain("opacity: 0");
  expect(fade).not.toContain("transform");
});
