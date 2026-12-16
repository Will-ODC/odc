import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildServer,
  COMMENT_RANKERS,
  DefaultModerationService,
  SEEDED_COMMENTS,
  sortComments,
  type PollComment,
} from "../src/index.js";

describe("Comment moderation & anti-echo-chamber sorting", () => {
  it("allows constructive disagreement and blocks abuse, violence, and doxxing", () => {
    const mod = new DefaultModerationService();
    assert.deepEqual(
      mod.screenComment(
        "I strongly disagree with dog-park funding first; lighting helps more people.",
      ),
      { allowed: true },
    );
    const violent = mod.screenComment("I will hurt them if this passes.");
    assert.equal(violent.allowed, false);
    if (!violent.allowed) assert.equal(violent.category, "violence_or_harm");

    const harass = mod.screenComment("You are worthless and should leave.");
    assert.equal(harass.allowed, false);
    if (!harass.allowed) assert.equal(harass.category, "harassment");

    const dox = mod.screenComment("Let's dox them and post their address.");
    assert.equal(dox.allowed, false);
    if (!dox.allowed) assert.equal(dox.category, "illegal_or_doxxing");
  });

  it("interleaves perspectives in balanced mode and supports trending/random", () => {
    const sample: PollComment[] = [
      {
        id: "1",
        pollId: "p",
        optionId: "a",
        authorLabel: "A1",
        anonymous: false,
        content: "a1",
        endorsements: 10,
        createdAt: "2026-12-10T01:00:00Z",
      },
      {
        id: "2",
        pollId: "p",
        optionId: "a",
        authorLabel: "A2",
        anonymous: false,
        content: "a2",
        endorsements: 9,
        createdAt: "2026-12-10T02:00:00Z",
      },
      {
        id: "3",
        pollId: "p",
        optionId: "b",
        authorLabel: "B1",
        anonymous: false,
        content: "b1",
        endorsements: 3,
        createdAt: "2026-12-10T03:00:00Z",
      },
      {
        id: "4",
        pollId: "p",
        optionId: "c",
        authorLabel: "C1",
        anonymous: false,
        content: "c1",
        endorsements: 1,
        createdAt: "2026-12-10T04:00:00Z",
      },
    ];

    const trending = sortComments(sample, "trending");
    assert.deepEqual(
      trending.map((c) => c.id),
      ["1", "2", "3", "4"],
    );

    // Balanced puts distinct perspectives (a, b) in slots 0 and 1 before a's second comment.
    const balanced = sortComments(sample, "balanced", () => 0.99);
    assert.equal(balanced[0]?.optionId, "a");
    assert.equal(balanced[1]?.optionId, "b");
    assert.equal(balanced.length, 4);

    const randomized = sortComments(sample, "random", () => 0);
    assert.equal(randomized.length, 4);
  });

  it("ships rankers that copy comments and accepts a custom ranker for the default sort", () => {
    const first = Object.freeze({ ...SEEDED_COMMENTS[0]! });
    const second = Object.freeze({ ...SEEDED_COMMENTS[1]! });
    const sample = Object.freeze([second, first]);

    for (const rank of Object.values(COMMENT_RANKERS)) {
      const ranked = rank(sample);
      assert.notStrictEqual(ranked, sample);
      assert.deepEqual(ranked.map((comment) => comment.id).sort(), [
        first.id,
        second.id,
      ]);
      for (const comment of ranked) {
        assert.notStrictEqual(
          comment,
          sample.find(({ id }) => id === comment.id),
        );
      }
    }

    assert.deepEqual(sortComments(sample), sample);
    assert.deepEqual(
      sortComments(sample, undefined, {
        ...COMMENT_RANKERS,
        balanced: (comments) =>
          comments.map((comment) => ({ ...comment })).reverse(),
      }),
      [first, second],
    );
  });
});

describe("Comments HTTP API and MCP get_comments", () => {
  it("lists, posts (named & anonymous), moderates (422), and validates errors (400/404)", async () => {
    const app = buildServer();
    try {
      const listRes = await app.inject({
        method: "GET",
        url: "/api/polls/park-upgrade/comments?sort=balanced",
      });
      assert.equal(listRes.statusCode, 200);
      assert.equal(listRes.headers["cache-control"], "no-store");
      assert.equal(listRes.headers["set-cookie"], undefined);
      const listBody = listRes.json() as {
        sort: string;
        framing: string;
        comments: PollComment[];
        endorsedCommentIds: string[];
      };
      assert.equal(listBody.sort, "balanced");
      assert.ok(listBody.framing.includes("collective action"));
      assert.ok(listBody.comments.length >= 3);
      assert.deepEqual(listBody.endorsedCommentIds, []);

      // Invalid sort -> 400; unknown poll -> 404.
      const invalidSort = await app.inject({
        method: "GET",
        url: "/api/polls/park-upgrade/comments?sort=bogus",
      });
      assert.equal(invalidSort.statusCode, 400);
      assert.deepEqual(invalidSort.json(), {
        error: "sort must be balanced, trending, or random",
      });
      assert.equal(
        (
          await app.inject({
            method: "GET",
            url: "/api/polls/nope/comments",
          })
        ).statusCode,
        404,
      );

      // Post an anonymous comment -> 201 with authorLabel forced to "Anonymous".
      const anonRes = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/comments",
        payload: {
          content: "Solar lights near the south entrance would help commuters.",
          optionId: "lighting",
          anonymous: true,
          authorLabel: "ShouldNotAppear",
        },
      });
      assert.equal(anonRes.statusCode, 201);
      assert.equal(anonRes.headers["set-cookie"], undefined);
      const anonComment = (anonRes.json() as { comment: PollComment }).comment;
      assert.equal(anonComment.anonymous, true);
      assert.equal(anonComment.authorLabel, "Anonymous");

      // Post a named comment -> 201.
      const namedRes = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/comments",
        payload: {
          content:
            "Let's try a small dog-park pilot and trail lights together.",
          anonymous: false,
          authorLabel: "Alex M.",
        },
      });
      assert.equal(namedRes.statusCode, 201);
      assert.equal(
        (namedRes.json() as { comment: PollComment }).comment.authorLabel,
        "Alex M.",
      );

      // Blocked by moderation -> 422.
      const blocked = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/comments",
        payload: { content: "I will hurt anyone who votes against this." },
      });
      assert.equal(blocked.statusCode, 422);
      assert.equal(blocked.headers["set-cookie"], undefined);
      assert.equal(
        (blocked.json() as { category: string }).category,
        "violence_or_harm",
      );

      // Short content / unknown optionId -> 400; unknown poll -> 404.
      const shortComment = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/comments",
        payload: { content: "hi" },
      });
      assert.equal(shortComment.statusCode, 400);
      assert.equal(shortComment.headers["set-cookie"], undefined);
      assert.deepEqual(shortComment.json(), {
        error: "Invalid comment payload (comment must be 3 to 600 characters)",
      });
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/polls/park-upgrade/comments",
            payload: { content: "Valid text", optionId: "nonexistent" },
          })
        ).statusCode,
        400,
      );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/polls/nope/comments",
            payload: { content: "Valid text here" },
          })
        ).statusCode,
        404,
      );

      // MCP get_comments returns the moderated comments.
      const mcpRes = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "get_comments",
            arguments: { pollId: "park-upgrade", sort: "trending" },
          },
        },
      });
      assert.equal(mcpRes.statusCode, 200);
      const mcpComments = (
        mcpRes.json() as {
          result: { structuredContent: { comments: PollComment[] } };
        }
      ).result.structuredContent.comments;
      assert.ok(mcpComments.some((c) => c.authorLabel === "Alex M."));

      // MCP get_comments error cases: unknown poll -> isError: true, bad sort -> -32602.
      const mcpMissing = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: { name: "get_comments", arguments: { pollId: "nope" } },
        },
      });
      assert.equal(
        (mcpMissing.json() as { result: { isError?: boolean } }).result.isError,
        true,
      );
      const mcpBadSort = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "get_comments",
            arguments: { pollId: "park-upgrade", sort: "bogus" },
          },
        },
      });
      assert.equal(
        (mcpBadSort.json() as { error: { code: number } }).error.code,
        -32602,
      );

      // Repeated sort query param -> 400; abusive authorLabel -> 422.
      assert.equal(
        (
          await app.inject({
            method: "GET",
            url: "/api/polls/park-upgrade/comments?sort=balanced&sort=random",
          })
        ).statusCode,
        400,
      );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/polls/park-upgrade/comments",
            payload: {
              content: "Normal comment body here.",
              anonymous: false,
              authorLabel: "go die",
            },
          })
        ).statusCode,
        422,
      );

      // Endorse (upvote) toggles cleanly per voter cookie and returns 404 for unknown comment.
      const endorse1 = await app.inject({
        method: "POST",
        url: `/api/polls/park-upgrade/comments/${anonComment.id}/endorse`,
      });
      assert.equal(endorse1.statusCode, 200);
      const cookie = String(endorse1.headers["set-cookie"]).split(";")[0] ?? "";
      assert.match(cookie, /^poll_voter_id=/);
      assert.equal(
        (endorse1.json() as { endorsed: boolean; comment: PollComment })
          .endorsed,
        true,
      );
      assert.equal(
        (endorse1.json() as { comment: PollComment }).comment.endorsements,
        1,
      );

      // GET /comments hydrates endorsedCommentIds for the caller's voter cookie.
      const hydratedRes = await app.inject({
        method: "GET",
        url: "/api/polls/park-upgrade/comments",
        headers: { cookie },
      });
      assert.equal(hydratedRes.statusCode, 200);
      assert.equal(hydratedRes.headers["cache-control"], "no-store");
      assert.equal(hydratedRes.headers["set-cookie"], undefined);
      assert.deepEqual(
        (hydratedRes.json() as { endorsedCommentIds: string[] })
          .endorsedCommentIds,
        [anonComment.id],
      );

      const endorse2 = await app.inject({
        method: "POST",
        url: `/api/polls/park-upgrade/comments/${anonComment.id}/endorse`,
        headers: { cookie },
      });
      assert.equal(endorse2.statusCode, 200);
      assert.equal((endorse2.json() as { endorsed: boolean }).endorsed, false);
      assert.equal(
        (endorse2.json() as { comment: PollComment }).comment.endorsements,
        0,
      );
      const missingComment = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/comments/missing/endorse",
      });
      assert.equal(missingComment.statusCode, 404);
      assert.equal(missingComment.headers["set-cookie"], undefined);
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/polls/unknown-poll/comments/c-1/endorse",
          })
        ).statusCode,
        404,
      );

      // Seeded site-guidance and app-governance meta-polls are exposed with categories.
      const pollsRes = await app.inject({ method: "GET", url: "/api/polls" });
      const polls = (
        pollsRes.json() as { polls: Array<{ id: string; category?: string }> }
      ).polls;
      assert.equal(
        polls.find((p) => p.id === "site-roadmap")?.category,
        "site",
      );
      assert.equal(
        polls.find((p) => p.id === "app-governance")?.category,
        "governance",
      );
    } finally {
      await app.close();
    }
  });

  it("uses the injected identity resolver for comment reads and writes", async (t) => {
    const calls: string[] = [];
    const app = buildServer({
      callerIdentityResolver: {
        readVoterId() {
          calls.push("read");
          return "injected-voter";
        },
        requireVoterId(req) {
          return this.readVoterId(req);
        },
        getOrAssignVoterId() {
          calls.push("assign");
          return "injected-voter";
        },
      },
    });
    t.after(() => app.close());
    const url = "/api/polls/park-upgrade/comments";

    const created = await app.inject({
      method: "POST",
      url,
      payload: { content: "Please add more lights near the park entrance." },
    });
    assert.equal(created.statusCode, 201);
    const { comment } = created.json<{ comment: PollComment }>();

    const endorsed = await app.inject({
      method: "POST",
      url: `${url}/${comment.id}/endorse`,
    });
    assert.equal(endorsed.statusCode, 200);

    const listed = await app.inject({ method: "GET", url });
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(listed.json().endorsedCommentIds, [comment.id]);
    assert.deepEqual(calls, ["assign", "read"]);
  });
});
