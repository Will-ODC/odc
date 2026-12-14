import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchComments, postComment, type PollSummary } from "../src/api.js";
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
    expect(screen.getByText("Loading conversation…")).toBeTruthy();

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
    expect(screen.getByText(/No perspectives shared yet/i)).toBeTruthy();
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

  it("interleaves comments, articles, and other polls below the active poll", async () => {
    const otherPoll: PollSummary = {
      id: "transit-priority",
      title: "Local Transit Priority",
      prompt: "Which transit upgrade should come first?",
      category: "governance",
      optionCount: 2,
      totalVotes: 9,
      themes: [],
    };
    const onSelectPoll = vi.fn();
    const onOpenVote = vi.fn();
    const user = userEvent.setup();

    render(
      <ConversationFeed
        poll={{ ...POLL, totalVotes: 4 }}
        polls={[{ ...POLL, totalVotes: 4 }, otherPoll]}
        framing="Goal: collective action"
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
          {
            id: "c2",
            pollId: "park-upgrade",
            optionId: "dog-park",
            authorLabel: "Sam K.",
            anonymous: false,
            content: "A fenced dog area keeps trails calm.",
            endorsements: 3,
            createdAt: "2026-12-10T01:05:00Z",
          },
        ]}
        loading={false}
        onSelectPoll={onSelectPoll}
        onOpenVote={onOpenVote}
        onPostComment={async () => ({ ok: true })}
      />,
    );

    expect(screen.getByText("What should we fund first?")).toBeTruthy();
    const cards = screen
      .getAllByRole("listitem")
      .map((card) => card.textContent);
    expect(cards.slice(0, 4)).toEqual([
      expect.stringContaining("Trail lamps help everyone."),
      expect.stringContaining(
        "Riverside Park capital budget: what $180k covers",
      ),
      expect.stringContaining("A fenced dog area keeps trails calm."),
      expect.stringContaining("Local Transit Priority"),
    ]);
    expect(screen.getByText("Governance")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Filter feed" })).toBeNull();
    expect(screen.queryByText(/^Goal:/)).toBeNull();
    expect(screen.getByPlaceholderText("Add your perspective…")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Vote on this poll" }));
    expect(onOpenVote).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole("button", { name: /Local Transit Priority/i }),
    );
    expect(onSelectPoll).toHaveBeenCalledWith("transit-priority");

    const readBtns = screen.getAllByRole("button", { name: "Read brief" });
    await user.click(readBtns[0]!);
    expect(
      screen.getByText(/Solar LED trail lighting along the 1.2 km main loop/i),
    ).toBeTruthy();
  });
});
