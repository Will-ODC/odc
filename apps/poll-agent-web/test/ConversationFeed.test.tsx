import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchComments,
  postComment,
  type PollComment,
  type PollSummary,
} from "../src/api.js";
import { ConversationFeed } from "../src/ConversationFeed.js";

const POLL: PollSummary = {
  id: "park-upgrade",
  title: "Riverside Park Upgrade",
  prompt: "What should we fund first?",
  optionCount: 2,
  themes: [
    {
      optionId: "lighting",
      label: "Night trail lighting",
      summary: "Solar LEDs",
    },
    { optionId: "dog-park", label: "Fenced dog park", summary: "Pet area" },
  ],
};

function makeComment(overrides: Partial<PollComment> = {}): PollComment {
  return {
    id: "c1",
    pollId: POLL.id,
    optionId: "lighting",
    authorLabel: "Maya R.",
    anonymous: false,
    content: "Trail lamps help everyone.",
    endorsements: 5,
    createdAt: "2026-12-10T01:00:00Z",
    ...overrides,
  };
}

function renderComments(comments: PollComment[]) {
  render(
    <ConversationFeed
      poll={POLL}
      comments={comments}
      loading={false}
      onPostComment={async () => ({ ok: true })}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("ConversationFeed and comments API client", () => {
  it("renders loading, error with Retry, and empty states", async () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <ConversationFeed
        poll={POLL}
        comments={[]}
        loading={true}
        onPostComment={async () => ({ ok: true })}
      />,
    );
    expect(screen.getByText("Loading comments…")).toBeTruthy();

    rerender(
      <ConversationFeed
        poll={POLL}
        comments={[]}
        loading={false}
        error="Comments offline"
        onRetry={onRetry}
        onPostComment={async () => ({ ok: true })}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("Comments offline");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <ConversationFeed
        poll={POLL}
        comments={[]}
        loading={false}
        onPostComment={async () => ({ ok: true })}
      />,
    );
    expect(
      screen.getByText("No comments yet — start the conversation."),
    ).toBeTruthy();
  });

  it("renders comments without manual sort controls, supports upvotes, pre-fills agent draft, posts anonymously, and retains draft on error", async () => {
    const onEndorseComment = vi.fn();
    const onPostComment = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "Blocked by moderation" })
      .mockResolvedValueOnce({ ok: true });
    const user = userEvent.setup();

    render(
      <ConversationFeed
        poll={POLL}
        comments={[
          {
            id: "c1",
            pollId: "park-upgrade",
            optionId: "lighting",
            authorLabel: "Maya R.",
            anonymous: false,
            content: "Trail lamps help everyone.",
            endorsements: 5,
            createdAt: "2026-12-10T01:00:00Z",
          },
        ]}
        loading={false}
        onEndorseComment={onEndorseComment}
        draftFromAgent={{
          content: "Let's fund both in phases",
          anonymous: true,
        }}
        onPostComment={onPostComment}
      />,
    );

    expect(screen.getByText("Trail lamps help everyone.")).toBeTruthy();
    expect(screen.getByText("Night trail lighting")).toBeTruthy();
    // Balanced / Trending / Random sort controls are abstracted away from users.
    expect(screen.queryByRole("button", { name: "Balanced" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Random" })).toBeNull();

    await user.click(
      screen.getByRole("button", { name: /Upvote comment by Maya R./i }),
    );
    expect(onEndorseComment).toHaveBeenCalledWith("c1");

    const textarea = screen.getByLabelText(
      "Add your perspective",
    ) as HTMLTextAreaElement;
    expect(textarea.value).toBe("Let's fund both in phases");

    await user.click(screen.getByRole("button", { name: "Post" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Blocked by moderation",
    );
    expect(textarea.value).toBe("Let's fund both in phases");

    await user.click(screen.getByRole("button", { name: "Post" }));
    expect(onPostComment).toHaveBeenLastCalledWith({
      content: "Let's fund both in phases",
      anonymous: true,
    });
    expect(textarea.value).toBe("");
  });

  it("Dismiss brings back what the voter had typed before the chat draft", async () => {
    const user = userEvent.setup();
    const onDismissDraft = vi.fn();
    const feed = (draft: { content: string; anonymous?: boolean } | null) => (
      <ConversationFeed
        poll={POLL}
        comments={[]}
        loading={false}
        draftFromAgent={draft}
        onDismissDraft={onDismissDraft}
        onPostComment={vi.fn()}
      />
    );
    const { rerender } = render(feed(null));
    const box = screen.getByLabelText<HTMLTextAreaElement>(
      "Add your perspective",
    );
    const anonymous =
      screen.getByLabelText<HTMLInputElement>("Post anonymously");
    await user.type(box, "My words");
    rerender(feed({ content: "First draft", anonymous: true }));
    rerender(feed({ content: "Second draft" }));
    expect(box.value).toBe("Second draft");
    expect(anonymous.checked).toBe(true);
    await user.click(
      screen.getByRole("button", { name: "Dismiss the suggested comment" }),
    );
    expect(onDismissDraft).toHaveBeenCalledTimes(1);
    expect(box.value).toBe("My words");
    expect(anonymous.checked).toBe(false);
    expect(document.activeElement).toBe(box);
    rerender(feed(null));
    expect(
      screen.queryByRole("button", { name: "Dismiss the suggested comment" }),
    ).toBeNull();
    expect(box.value).toBe("My words");
  });

  it("calls /api/polls/:id/comments for fetchComments and postComment", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            pollId: "park-upgrade",
            sort: "random",
            framing: "Collective action",
            comments: [],
            comment: { id: "c2" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await fetchComments("park-upgrade", "random");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/polls/park-upgrade/comments?sort=random",
      expect.objectContaining({ credentials: "same-origin" }),
    );

    await postComment("park-upgrade", {
      content: "Test perspective",
      anonymous: true,
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/polls/park-upgrade/comments",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("counts and lists only comments for this poll in the supplied order", () => {
    const comment = makeComment();
    render(
      <ConversationFeed
        poll={POLL}
        comments={[
          comment,
          {
            ...comment,
            id: "other",
            pollId: "transit",
            content: "Add bus lanes.",
          },
          {
            ...comment,
            id: "c2",
            optionId: null,
            content: "Protect the riverside path.",
          },
        ]}
        loading={false}
        onPostComment={async () => ({ ok: true })}
      />,
    );

    expect(screen.getByRole("heading", { name: "Comments (2)" })).toBeTruthy();
    expect(
      screen.getAllByRole("listitem").map((row) => row.textContent),
    ).toEqual([
      expect.stringContaining("Trail lamps help everyone."),
      expect.stringContaining("Protect the riverside path."),
    ]);
    expect(screen.getByPlaceholderText("Add your perspective…")).toBeTruthy();
  });

  it.each([
    ["2026-12-15T11:59:30Z", "Just now"],
    ["2026-12-15T11:55:00Z", "5m ago"],
    ["2026-12-15T10:00:00Z", "2h ago"],
    ["2026-12-12T12:00:00Z", "3d ago"],
    ["2026-12-08T12:00:00Z", null],
  ])("renders a semantic timestamp for %s", (createdAt, relativeLabel) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-15T12:00:00Z"));
    renderComments([makeComment({ createdAt })]);

    const date = new Date(createdAt);
    const label =
      relativeLabel ??
      new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(
        date,
      );
    const time = screen.getByText(label);
    expect(time.matches(".comment-byline time")).toBe(true);
    expect(time.getAttribute("datetime")).toBe(createdAt);
    expect(time.getAttribute("title")).toBe(
      new Intl.DateTimeFormat("en", {
        dateStyle: "full",
        timeStyle: "long",
      }).format(date),
    );
  });

  it("updates a comment's relative timestamp while the feed stays mounted", () => {
    const comment = makeComment();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(comment.createdAt));
    renderComments([comment]);

    const timestamp = screen.getByText("Just now");
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(timestamp.textContent).toBe("10m ago");

    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("omits invalid and missing timestamps", () => {
    const missing = makeComment({ id: "missing" });
    Reflect.deleteProperty(missing, "createdAt");
    renderComments([makeComment({ createdAt: "invalid" }), missing]);

    const feed = screen.getByRole("region", { name: "Comments" });
    expect(feed.querySelector("time")).toBeNull();
    expect(feed.textContent).not.toMatch(/Invalid Date|NaN/);
  });

  it("shows short comments in full and toggles long comments independently by keyboard", async () => {
    const user = userEvent.setup();
    const prefix = "Keep the trail accessible. ".repeat(8);
    const longComment = `${prefix}Extraordinary improvements would help.`;
    const multiline =
      "First line\nSecond line\nThird line\nFourth line\nFifth line";
    const short = makeComment();
    renderComments([
      makeComment({ id: "long", content: longComment }),
      makeComment({ id: "multiline", content: multiline }),
      short,
    ]);

    const [longRow, multilineRow, shortRow] = screen
      .getAllByRole("listitem")
      .map((row) => within(row));
    const more = longRow!.getByRole("button", { name: "Show more" });
    const multilineMore = multilineRow!.getByRole("button", {
      name: "Show more",
    });
    const body = document.getElementById(more.getAttribute("aria-controls")!);
    expect(body?.textContent).toBe(`${prefix}Extraordinary…`);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(multilineRow!.queryByText(/Fifth line/)).toBeNull();
    expect(shortRow!.getByText(short.content)).toBeTruthy();
    expect(shortRow!.queryByRole("button")).toBeNull();

    await user.tab();
    expect(document.activeElement).toBe(more);
    await user.keyboard("{Enter}");
    const less = longRow!.getByRole("button", { name: "Show less" });
    expect(less.getAttribute("aria-expanded")).toBe("true");
    expect(body?.textContent).toBe(longComment);
    expect(multilineMore.getAttribute("aria-expanded")).toBe("false");

    await user.tab();
    expect(document.activeElement).toBe(multilineMore);
    await user.keyboard(" ");
    expect(multilineRow!.getByText(/Fifth line/)).toBeTruthy();

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(less);
    await user.keyboard("{Enter}");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(body?.textContent).toBe(`${prefix}Extraordinary…`);
    expect(multilineMore.getAttribute("aria-expanded")).toBe("true");
  });
});
