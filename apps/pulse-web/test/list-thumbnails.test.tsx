// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Browse } from "../src/screens/Browse.js";
import type { PollPage, PollSummary, PublicImage } from "../src/api/types.js";
import { stubApi } from "./stub-api.js";
import {
  contributionFixture,
  parkPicture,
  stubContributionsApi,
} from "./contributions-fixtures.js";

/*
 * #427: a square thumbnail beside every Home/Explore row. The picture is
 * `image.thumbUrl` with empty alt text; without one the row draws its
 * community's letter tile, hidden from screen readers. The picture adds
 * nothing to what the row's link is called.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const picture = (id: string): PublicImage => ({
  kind: "upload",
  displayUrl: `/api/poll-images/${id}/display.webp`,
  thumbUrl: `/api/poll-images/${id}/thumb.webp`,
  width: 1600,
  height: 900,
  alt: `Described ${id}`,
});

const row = (id: string, over: Partial<PollSummary> = {}): PollSummary => ({
  id,
  question: `Question ${id}`,
  method: "single",
  open: true,
  createdAt: "2026-10-21T12:00:00.000Z",
  closesAt: null,
  ...over,
});
const page = (polls: PollSummary[], nextCursor: string | null = null) =>
  ({ polls, nextCursor }) satisfies PollPage;

/** The `<li>` that holds the link with this exact name. */
function rowOf(name: string) {
  return screen.getByRole("link", { name }).closest("li")!;
}
/** The row's thumbnail square: the picture or the tile inside it. */
function thumbOf(name: string) {
  return rowOf(name).querySelector(".list-thumb")!;
}

it("shows each poll's square crop beside its title, as decoration", async () => {
  const listPolls = vi
    .fn()
    .mockResolvedValue(
      page([
        row("garden", { image: picture("garden") }),
        row("closed", { open: false, image: picture("closed") }),
      ]),
    );
  render(<Browse api={stubApi({ listPolls })} community="campus" />);
  await screen.findByRole("link", { name: "Question garden" });

  const img = thumbOf("Question garden").querySelector("img")!;
  expect(img.getAttribute("src")).toBe("/api/poll-images/garden/thumb.webp");
  expect(img.getAttribute("alt")).toBe("");
  // A closed poll keeps its picture as it is.
  const closed = thumbOf("Question closed").querySelector("img")!;
  expect(closed.getAttribute("src")).toBe("/api/poll-images/closed/thumb.webp");
  // Decorative: nothing in the list is announced as an image, and the
  // description is never put on the row.
  const list = screen.getByRole("list");
  expect(within(list).queryByRole("img")).toBeNull();
  expect(list.textContent).not.toContain("Described");
  // The picture sits first in the row, before the text, never inside the link.
  expect(rowOf("Question garden").firstElementChild).toBe(
    thumbOf("Question garden"),
  );
  expect(
    screen.getByRole("link", { name: "Question garden" }).querySelector("img"),
  ).toBeNull();
});

it("draws the community's letter tile for a poll with no picture, or none sent", async () => {
  const listPolls = vi
    .fn()
    .mockResolvedValue(
      page([row("tiled", { image: { kind: "tile" } }), row("legacy")]),
    );
  render(<Browse api={stubApi({ listPolls })} community="campus" />);
  await screen.findByRole("link", { name: "Question tiled" });
  for (const name of ["Question tiled", "Question legacy"]) {
    const square = thumbOf(name);
    expect(square.querySelector("img")).toBeNull();
    const tile = square.querySelector(".community-tile") as HTMLElement;
    // A community with no known label is named by its ID, as the subtitle is.
    expect(tile.textContent).toBe("C");
    expect(tile.getAttribute("aria-hidden")).toBe("true");
    expect(tile.style.backgroundColor).toBe("var(--tile-2)");
  }
});

it("labels General's tiles G", async () => {
  const listPolls = vi.fn().mockResolvedValue(page([row("one")]));
  render(
    <Browse
      api={stubApi({ listPolls })}
      community="pulse-general"
      contributionsClient={stubContributionsApi({
        list: async () => ({ contributions: [], nextCursor: null }),
      })}
    />,
  );
  await screen.findByRole("link", { name: "Question one" });
  const tile = thumbOf("Question one").querySelector(".community-tile")!;
  expect(tile.textContent).toBe("G");
  expect((tile as HTMLElement).style.backgroundColor).toBe("var(--tile-1)");
});

it.each([
  ["missing", { ...picture("x"), thumbUrl: undefined }],
  [
    "another site's",
    { ...picture("x"), thumbUrl: "https://evil.example/t.webp" },
  ],
  ["a non-path", { ...picture("x"), thumbUrl: "javascript:alert(1)" }],
])("draws the tile when the thumbnail address is %s", async (_, image) => {
  const listPolls = vi
    .fn()
    .mockResolvedValue(
      page([row("odd", { image: image as unknown as PublicImage })]),
    );
  render(<Browse api={stubApi({ listPolls })} community="campus" />);
  await screen.findByRole("link", { name: "Question odd" });
  expect(thumbOf("Question odd").querySelector("img")).toBeNull();
  expect(
    thumbOf("Question odd").querySelector(".community-tile")?.textContent,
  ).toBe("C");
});

it("shows the letter tile in place of a picture that fails to load, keeping the row", async () => {
  const listPolls = vi
    .fn()
    .mockResolvedValue(page([row("broken", { image: picture("broken") })]));
  render(<Browse api={stubApi({ listPolls })} community="campus" />);
  await screen.findByRole("link", { name: "Question broken" });
  const square = thumbOf("Question broken");
  fireEvent.error(square.querySelector("img")!);
  expect(square.querySelector("img")).toBeNull();
  expect(square.querySelector(".community-tile")?.textContent).toBe("C");
  // Same square, still first in the row; title, state and link unchanged.
  expect(rowOf("Question broken").firstElementChild).toBe(square);
  expect(
    screen.getByRole("link", { name: "Question broken" }).getAttribute("href"),
  ).toBe("/?poll=broken");
  expect(within(rowOf("Question broken")).getByText("Open")).toBeTruthy();
});

it("gives contributions the same row: thumbnail first, tag, title, state", async () => {
  const listPolls = vi
    .fn()
    .mockResolvedValue(page([row("poll", { image: picture("poll") })]));
  const contributions = stubContributionsApi({
    list: async () => ({
      contributions: [
        contributionFixture({
          id: "park",
          image: parkPicture,
          createdAt: "2026-10-22T12:00:00.000Z",
        }),
        contributionFixture({
          id: "barrels",
          title: "Rain barrels",
          kind: "group_buy",
          image: { kind: "tile" },
          createdAt: "2026-10-23T12:00:00.000Z",
        }),
      ],
      nextCursor: null,
    }),
  });
  render(
    <Browse
      api={stubApi({ listPolls })}
      community="pulse-general"
      contributionsClient={contributions}
    />,
  );
  const park = await screen.findByRole("link", {
    name: "Make the park accessible",
  });
  // The link's name is the title alone; the tag stays its description.
  expect(park.getAttribute("aria-describedby")).toBeTruthy();
  const parkImg = thumbOf("Make the park accessible").querySelector("img")!;
  expect(parkImg.getAttribute("src")).toBe(parkPicture.thumbUrl);
  expect(parkImg.getAttribute("alt")).toBe("");
  expect(
    thumbOf("Rain barrels").querySelector(".community-tile")?.textContent,
  ).toBe("G");

  // One structure for both kinds: square, then a text column.
  const shape = (li: HTMLElement) =>
    Array.from(li.children).map((child) => child.className);
  const pollRow = rowOf("Question poll");
  const contributionRow = rowOf("Rain barrels");
  expect(shape(pollRow)).toEqual(["list-thumb", "browse__text"]);
  expect(shape(contributionRow)).toEqual(shape(pollRow));
  expect(
    contributionRow.querySelector(".browse__text")!.firstElementChild!
      .className,
  ).toBe("browse__tag");
});

it("keeps the row's accessible name to its title and description to its tag", async () => {
  const listPolls = vi
    .fn()
    .mockResolvedValue(page([row("named", { image: picture("named") })]));
  render(
    <Browse
      api={stubApi({ listPolls })}
      community="pulse-general"
      contributionsClient={stubContributionsApi({
        list: async () => ({
          contributions: [contributionFixture({ image: parkPicture })],
          nextCursor: null,
        }),
      })}
    />,
  );
  // Exact names: a picture or letter in the name would fail these.
  expect(
    await screen.findByRole("link", { name: "Question named" }),
  ).toBeTruthy();
  const contribution = screen.getByRole("link", {
    name: "Make the park accessible",
  });
  const describedBy = contribution.getAttribute("aria-describedby")!;
  expect(document.getElementById(describedBy)?.textContent).toBe(
    "Contribution · Community project",
  );
  // What a screen reader meets in the row is still tag, title, state: the
  // picture has empty alt text and the only other text is the hidden tile.
  const readable = (li: HTMLElement) =>
    Array.from(li.children)
      .filter((child) => !child.matches(".list-thumb"))
      .map((child) => child.textContent)
      .join("");
  expect(readable(rowOf("Make the park accessible"))).toBe(
    "Contribution · Community projectMake the park accessibleOpen",
  );
  expect(readable(rowOf("Question named"))).toBe("Question namedOpen");
  for (const square of document.querySelectorAll(".list-thumb"))
    for (const node of square.querySelectorAll("*"))
      expect(
        node.matches("img[alt='']") ||
          node.closest("[aria-hidden='true']") !== null,
      ).toBe(true);
});

it("keeps pictures across Load more with one listing request per page", async () => {
  const listPolls = vi
    .fn()
    .mockResolvedValueOnce(
      page([row("first", { image: picture("first") })], "next"),
    )
    .mockResolvedValueOnce(page([row("second", { image: picture("second") })]));
  const poll = vi.fn();
  const pollPictureAccess = vi.fn();
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const user = userEvent.setup();
  render(
    <Browse
      api={stubApi({ listPolls, poll, pollPictureAccess })}
      community="campus"
    />,
  );
  await screen.findByRole("link", { name: "Question first" });
  await user.click(screen.getByRole("button", { name: "Load more" }));
  await screen.findByRole("link", { name: "Question second" });

  for (const id of ["first", "second"])
    expect(
      thumbOf(`Question ${id}`).querySelector("img")?.getAttribute("src"),
    ).toBe(`/api/poll-images/${id}/thumb.webp`);
  expect(listPolls.mock.calls).toEqual([["campus"], ["campus", "next"]]);
  expect(poll).not.toHaveBeenCalled();
  expect(pollPictureAccess).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
