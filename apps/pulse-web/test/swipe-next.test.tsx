// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it } from "vitest";
import { App } from "../src/App.js";
import { castYes } from "./conversation-fixtures.js";
import { graph, poll, stubApi } from "./stub-api.js";

beforeAll(() => import("../src/components/BarChart.js"));
afterEach(cleanup);

const main = () => within(screen.getByRole("main"));
function swipeLeft(over: HTMLElement, dx = -120) {
  const down = { identifier: 1, clientX: 300, clientY: 400 };
  const up = { identifier: 1, clientX: 300 + dx, clientY: 410 };
  fireEvent.touchStart(over, { touches: [down], changedTouches: [down] });
  fireEvent.touchMove(over, { touches: [up], changedTouches: [up] });
  fireEvent.touchEnd(over, { touches: [], changedTouches: [up] });
}

it("draws Loading… outside the question wrapper, so only a loaded question slides in (#554)", async () => {
  history.replaceState(null, "", "/?poll=ads-free");
  render(<App api={stubApi({ poll: () => new Promise<never>(() => {}) })} />);
  const loading = await main().findByText("Loading…");
  expect(loading.closest(".conversation__scroll")).not.toBeNull();
  expect(loading.closest(".conversation__question")).toBeNull();
});

it("a left swipe over an answered question opens the next one, like Next question (#554)", async () => {
  const first = poll({ next: [null, "parks"] });
  const parks = poll({ id: "parks", question: "More parks?" });
  history.replaceState(null, "", "/?poll=ads-free");
  render(<App api={stubApi({ poll: graph([first, parks]), cast: castYes })} />);
  const user = userEvent.setup();
  const heading = await main().findByRole("heading", {
    name: first.question,
    level: 1,
  });
  // Not answered yet: there is nothing to move on to.
  swipeLeft(heading);
  expect(location.search).toBe("?poll=ads-free");

  await user.click(main().getByRole("radio", { name: "Yes" }));
  await user.click(main().getByRole("button", { name: "Submit" }));
  await main().findByRole("button", { name: "Next question" });
  const answered = main().getByRole("heading", {
    name: first.question,
    level: 1,
  });
  // A short drag is not a swipe.
  swipeLeft(answered, -30);
  expect(location.search).toBe("?poll=ads-free");

  swipeLeft(answered);
  const next = await main().findByRole("heading", {
    name: parks.question,
    level: 1,
  });
  expect(location.search).toBe("?poll=parks");
  // Focus lands where Next question puts it: the new question's heading.
  await waitFor(() => expect(document.activeElement).toBe(next));
});

it("a left swipe that starts on the closed phone sheet opens the next question too", async () => {
  // The sheet is drawn beside the scroll area (a portal); the swipe still
  // reaches the page's handlers.
  const first = poll({ next: [null, "parks"] });
  const parks = poll({ id: "parks", question: "More parks?" });
  history.replaceState(null, "", "/?poll=ads-free");
  render(<App api={stubApi({ poll: graph([first, parks]), cast: castYes })} />);
  const user = userEvent.setup();
  await main().findByRole("heading", { name: first.question, level: 1 });
  await user.click(main().getByRole("radio", { name: "Yes" }));
  await user.click(main().getByRole("button", { name: "Submit" }));
  await main().findByRole("button", { name: "Next question" });
  // jsdom has no matchMedia: the phone layout, its sheet closed to a button.
  const sheet = within(screen.getByRole("complementary", { name: "Voting" }));
  swipeLeft(sheet.getByRole("button", { name: "Change my answer" }));
  await main().findByRole("heading", { name: parks.question, level: 1 });
  expect(location.search).toBe("?poll=parks");
});

it("fades in a question reached with Back, and slides in the next one again after (#560)", async () => {
  const first = poll({ next: [null, "parks"] });
  const parks = poll({ id: "parks", question: "More parks?" });
  history.replaceState(null, "", "/?poll=ads-free");
  render(<App api={stubApi({ poll: graph([first, parks]), cast: castYes })} />);
  const user = userEvent.setup();
  const back = () =>
    screen.getByRole("main").classList.contains("conversation__main--back");
  await main().findByRole("heading", { name: first.question, level: 1 });
  await user.click(main().getByRole("radio", { name: "Yes" }));
  await user.click(main().getByRole("button", { name: "Submit" }));
  await user.click(
    await main().findByRole("button", { name: "Next question" }),
  );
  await main().findByRole("heading", { name: parks.question, level: 1 });
  expect(back()).toBe(false);
  await user.click(main().getByRole("radio", { name: "Yes" }));
  await user.click(main().getByRole("button", { name: "Submit" }));
  const rail = within(screen.getByRole("navigation", { name: "My votes" }));
  await rail.findByRole("link", { name: parks.question });

  history.replaceState(null, "", "/?poll=ads-free");
  fireEvent(window, new PopStateEvent("popstate"));
  await main().findByRole("heading", { name: first.question, level: 1 });
  expect(back()).toBe(true);

  // Any question link afterwards moves forward again.
  await user.click(rail.getByRole("link", { name: parks.question }));
  await main().findByRole("heading", { name: parks.question, level: 1 });
  expect(back()).toBe(false);
});
