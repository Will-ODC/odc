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
    const comment = {
      id: "c1",
      pollId: POLL.id,
      optionId: "lighting",
      authorLabel: "Maya R.",
      anonymous: false,
      content: "Trail lamps help everyone.",
      endorsements: 5,
      createdAt: "2026-12-10T01:00:00Z",
    };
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
});
