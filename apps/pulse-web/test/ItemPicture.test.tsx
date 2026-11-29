// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CommunityTile } from "../src/components/ItemPicture.js";

afterEach(cleanup);

it("draws the letter tile as decoration, hidden from screen readers", () => {
  const { container } = render(<CommunityTile id="park" label="parks" />);
  const tile = container.querySelector(".item-picture--tile")!;
  expect(tile.textContent).toBe("P");
  expect(tile.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByRole("img")).toBeNull();
  expect((tile as HTMLElement).style.backgroundColor).toMatch(
    /^var\(--tile-[123]\)$/,
  );
});
