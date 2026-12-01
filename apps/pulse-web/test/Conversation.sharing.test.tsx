// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { Poll } from "../src/api/types.js";
import { Conversation } from "../src/screens/Conversation.js";
import { graph, poll, stubApi } from "./stub-api.js";
import { main, card, answer, castYes } from "./conversation-fixtures.js";

afterEach(cleanup);
// ResultsPanel lazy-loads the chart; load its module up front so a cold
// test run does not outwait findBy's default timeout transforming Recharts.
beforeAll(() => import("../src/components/BarChart.js"));

it("shows the just-posted line only when told the question was just posted", async () => {
  const onDismiss = vi.fn();
  const { unmount } = render(
    <Conversation
      api={stubApi()}
      pollId="ads-free"
      posted={{ url: "https://pulse.test/?poll=ads-free", onDismiss }}
    />,
  );
  expect(await screen.findByText(/Your question is live/)).toBeTruthy();
  await main().findByRole("heading", { name: poll().question, level: 1 });
  const close = within(
    screen.getByRole("group", { name: "Question posted" }),
  ).getByRole("button", { name: "Close" });
  close.focus();
  // jsdom has no scrollIntoView: a stand-in to watch.
  const scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: scrollIntoView,
    configurable: true,
    writable: true,
  });
  try {
    await userEvent.keyboard("{Enter}");
  } finally {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  }
  expect(onDismiss).toHaveBeenCalledTimes(1);
  // Focus goes to the question the line sat over, not to the page, and the
  // question scrolls back into view if it had gone out of it.
  const heading = main().getByRole("heading", {
    name: poll().question,
    level: 1,
  });
  expect(document.activeElement).toBe(heading);
  expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  expect(scrollIntoView.mock.contexts).toEqual([heading]);
  unmount();
  render(<Conversation api={stubApi()} pollId="ads-free" />);
  await main().findByRole("heading", { name: poll().question, level: 1 });
  expect(screen.queryByText(/Your question is live/)).toBeNull();
});

it("offers one Copy link under the question, and none while the posted line shows it", async () => {
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  try {
    const { unmount } = render(
      <Conversation api={stubApi()} pollId="ads-free" />,
    );
    await main().findByRole("heading", { name: poll().question, level: 1 });
    expect(main().getAllByRole("button", { name: /Copy link/ })).toHaveLength(
      1,
    );
    await userEvent.click(
      main().getByRole("button", { name: `Copy link to ${poll().question}` }),
    );
    expect(writeText).toHaveBeenCalledWith(
      new URL("/?poll=ads-free", location.href).href,
    );
    expect(await main().findByRole("button", { name: "Copied" })).toBe(
      document.activeElement,
    );
    unmount();

    render(
      <Conversation
        api={stubApi()}
        pollId="ads-free"
        posted={{
          url: "https://pulse.test/?poll=ads-free",
          onDismiss: vi.fn(),
        }}
      />,
    );
    await main().findByRole("heading", { name: poll().question, level: 1 });
    expect(screen.getAllByRole("button", { name: /Copy link/ })).toHaveLength(
      1,
    );
    expect(screen.getByText(/Your question is live/)).toBeTruthy();
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
  }
});

it("ends the just-posted line when Next moves to another question", async () => {
  const first = poll({ next: [null, "parks"] });
  const parks = poll({ id: "parks", question: "More parks?" });
  const onDismiss = vi.fn();
  render(
    <Conversation
      api={stubApi({ cast: castYes, poll: graph([first, parks]) })}
      pollId={first.id}
      posted={{ url: "https://pulse.test/?poll=ads-free", onDismiss }}
    />,
  );
  await main().findByRole("heading", { name: first.question, level: 1 });
  const user = await answer("Yes");
  await user.click(
    within(card()).getByRole("button", { name: "Next question" }),
  );
  await main().findByRole("heading", { name: "More parks?", level: 1 });
  expect(screen.queryByText(/Your question is live/)).toBeNull();
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it("keeps the posted notice, and a press on it, while the question loads (#500)", async () => {
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  let arrive: (value: Poll) => void = () => {};
  try {
    render(
      <Conversation
        api={stubApi({
          poll: () =>
            new Promise<Poll>((resolve) => {
              arrive = resolve;
            }),
        })}
        pollId="ads-free"
        posted={{
          url: "https://pulse.test/?poll=ads-free",
          onDismiss: vi.fn(),
        }}
      />,
    );
    const notice = () =>
      within(screen.getByRole("group", { name: "Question posted" }));
    const copy = notice().getByRole("button", { name: "Copy link" });
    await userEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("https://pulse.test/?poll=ads-free");
    expect(await notice().findByRole("button", { name: "Copied" })).toBe(copy);

    await act(async () => arrive(poll()));
    await main().findByRole("heading", { name: poll().question, level: 1 });
    // The same button, still saying Copied and still focused: loading the
    // question did not redraw the notice.
    expect(copy.isConnected).toBe(true);
    expect(notice().getByRole("button", { name: "Copied" })).toBe(copy);
    expect(document.activeElement).toBe(copy);
    await userEvent.click(copy);
    expect(writeText).toHaveBeenCalledTimes(2);
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
  }
});

it("scrolls the posted notice with its question, loading and loaded (#500)", async () => {
  let arrive: (value: Poll) => void = () => {};
  render(
    <Conversation
      api={stubApi({
        poll: () =>
          new Promise<Poll>((resolve) => {
            arrive = resolve;
          }),
      })}
      pollId="ads-free"
      posted={{ url: "https://pulse.test/?poll=ads-free", onDismiss: vi.fn() }}
    />,
  );
  const notice = screen.getByRole("group", { name: "Question posted" });
  // First in the question's column, inside its scroll area, while loading.
  const column = notice.parentElement!;
  expect(column.classList.contains("conversation__column")).toBe(true);
  expect(column.parentElement!.classList).toContain("conversation__scroll");
  expect(column.firstElementChild).toBe(notice);
  expect(within(column).getByText("Loading…")).toBeTruthy();

  await act(async () => arrive(poll()));
  const heading = await main().findByRole("heading", {
    name: poll().question,
    level: 1,
  });
  // Still there, still first, now over the question in the same column.
  expect(notice.parentElement).toBe(column);
  expect(column.firstElementChild).toBe(notice);
  expect(column.contains(heading)).toBe(true);
  expect(column.closest(".conversation__question")).not.toBeNull();
  // Only the question slides in as it arrives, never the notice over it.
  expect(heading.closest(".conversation__arrive")).not.toBeNull();
  expect(notice.closest(".conversation__arrive")).toBeNull();
});

it("focuses the page when the posted notice closes before its question loads", async () => {
  const onDismiss = vi.fn();
  render(
    <Conversation
      api={stubApi({ poll: () => new Promise<Poll>(() => {}) })}
      pollId="ads-free"
      posted={{ url: "https://pulse.test/?poll=ads-free", onDismiss }}
    />,
  );
  await userEvent.click(
    within(screen.getByRole("group", { name: "Question posted" })).getByRole(
      "button",
      { name: "Close" },
    ),
  );
  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(screen.getByRole("main"));
});
