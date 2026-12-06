// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { PollPage, PollSummary } from "../src/api/types.js";
import { Browse } from "../src/screens/Browse.js";
import {
  contributionFixture,
  stubContributionsApi,
} from "./contributions-fixtures.js";
import { stubApi } from "./stub-api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = (id: string, context?: string | null): PollSummary => ({
  id,
  question: `Question ${id}`,
  method: "single",
  open: true,
  createdAt: "2026-11-11T12:00:00.000Z",
  closesAt: null,
  ...(context === undefined ? {} : { context }),
});
const page = (
  polls: PollSummary[],
  nextCursor: string | null = null,
): PollPage => ({ polls, nextCursor });
const excerptOf = (link: HTMLElement) =>
  link.closest("li")!.querySelector(".browse__excerpt");

it("puts plain text between the Explore title link and status, with its own direction", async () => {
  const cast = vi.fn();
  const listPolls = vi
    .fn()
    .mockResolvedValue(
      page([
        row("garden", "\u202e<b>Garden</b>\n[map](/park)"),
        row("omitted"),
        row("null", null),
        row("blank", " \t\u00a0"),
        row("bidi", "\u061c\u2067\u2069"),
      ]),
    );
  render(<Browse api={stubApi({ listPolls, cast })} community="campus" />);
  const title = await screen.findByRole("link", {
    name: "Question garden",
  });
  const excerpt = excerptOf(title);
  expect(excerpt?.tagName).toBe("P");
  expect(excerpt?.getAttribute("dir")).toBe("auto");
  expect(excerpt?.textContent).toBe("<b>Garden</b> [map](/park)");
  expect(excerpt?.childElementCount).toBe(0);
  expect(title.nextElementSibling).toBe(excerpt);
  expect(excerpt?.nextElementSibling?.className).toBe("browse__status");
  for (const id of ["omitted", "null", "blank", "bidi"]) {
    const link = screen.getByRole("link", {
      name: `Question ${id}`,
    });
    expect(excerptOf(link)).toBeNull();
  }

  // Capture native link activation without asking jsdom to load a new page.
  const destinations: string[] = [];
  title.addEventListener("click", (event) => {
    destinations.push(title.getAttribute("href")!);
    event.preventDefault();
  });
  const user = userEvent.setup();
  await user.click(title);
  expect(document.activeElement).toBe(title);
  await user.keyboard("{Enter}");
  expect(destinations).toEqual(["/?poll=garden", "/?poll=garden"]);
  expect(cast).not.toHaveBeenCalled();
});

it.each([false, true])(
  "uses listing excerpts on General with Contributions only set to %s",
  async (contributionsOnly) => {
    const listPolls = vi
      .fn()
      .mockResolvedValue(page([row("home", "A question for General.")]));
    const detail = vi.fn();
    const contributions = stubContributionsApi({
      detail,
      list: async () => ({
        contributions: [
          contributionFixture({ description: "Build a\n ramp together." }),
          contributionFixture({
            id: "blank",
            title: "Blank description",
            description: "\u200b \u2060",
          }),
        ],
        nextCursor: null,
      }),
    });
    render(
      <Browse
        api={stubApi({ listPolls })}
        community="pulse-general"
        contributionsOnly={contributionsOnly}
        contributionsClient={contributions}
      />,
    );
    const title = await screen.findByRole("link", {
      name: "Make the park accessible",
    });
    expect(excerptOf(title)?.textContent).toBe("Build a ramp together.");
    expect(
      excerptOf(screen.getByRole("link", { name: "Blank description" })),
    ).toBeNull();
    if (!contributionsOnly) {
      const poll = await screen.findByRole("link", {
        name: "Question home",
      });
      expect(excerptOf(poll)?.textContent).toBe("A question for General.");
    }
    expect(detail).not.toHaveBeenCalled();
  },
);

it("keeps earlier excerpts and adds new ones with one poll listing request per page", async () => {
  const listPolls = vi
    .fn()
    .mockResolvedValueOnce(page([row("first", "First context")], "next"))
    .mockResolvedValueOnce(page([row("second", "Second context")]));
  const poll = vi.fn();
  const pollPictureAccess = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    <Browse
      api={stubApi({ listPolls, poll, pollPictureAccess })}
      community="campus"
    />,
  );
  const first = await screen.findByRole("link", { name: "Question first" });
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  const second = await screen.findByRole("link", { name: "Question second" });
  expect(excerptOf(first)?.textContent).toBe("First context");
  expect(excerptOf(second)?.textContent).toBe("Second context");
  expect(listPolls.mock.calls).toEqual([["campus"], ["campus", "next"]]);
  expect(poll).not.toHaveBeenCalled();
  expect(pollPictureAccess).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
