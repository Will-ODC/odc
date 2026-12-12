import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildServer,
  getVoteMethod,
  InMemoryPollStore,
  type LlmAdapter,
  type PollResults,
  type VotePair,
} from "../src/index.js";

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  assert.ok(first, "expected Set-Cookie header");
  return first.split(";")[0] ?? "";
}

function postBallot(
  app: ReturnType<typeof buildServer>,
  sessionId: string,
  cookie: string,
  pairs: VotePair[],
) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/ballot`,
    headers: { cookie },
    payload: { pairs },
  });
}

describe("ADR-0021 VoteMethod registry", () => {
  const options = [
    { id: "a", label: "Alpha" },
    { id: "b", label: "Beta" },
    { id: "c", label: "Gamma" },
  ];

  it("validates singleMethod constraints and guards getVoteMethod against prototype keys", () => {
    assert.equal(getVoteMethod("toString"), undefined);
    assert.equal(getVoteMethod("constructor"), undefined);
    const single = getVoteMethod("single")!;
    assert.equal(single.validate([], options).ok, false);
    assert.equal(
      single.validate([{ optionId: "a", value: 2 }], options).ok,
      false,
    );
    assert.equal(
      single.validate(
        [
          { optionId: "a", value: 1 },
          { optionId: "b", value: 1 },
        ],
        options,
      ).ok,
      false,
    );
    const ok = single.validate([{ optionId: "a", value: 1 }], options);
    assert.ok(ok.ok);
    const tally = single.tally([ok.pairs], options);
    assert.equal(tally.totalVotes, 1);
    assert.equal(tally.counts.find((c) => c.optionId === "a")?.share, 1);
  });

  it("validates and tallies approval ballots with multi-select, maxSelections, and deduplication", () => {
    const approval = getVoteMethod("approval")!;
    assert.equal(
      approval.validate([{ optionId: "a", value: 2 }], options).ok,
      false,
    );
    assert.equal(
      approval.validate(
        [
          { optionId: "a", value: 1 },
          { optionId: "b", value: 1 },
        ],
        options,
        {
          maxSelections: 1,
        },
      ).ok,
      false,
    );
    assert.equal(
      approval.validate(
        [
          { optionId: "a", value: 1 },
          { optionId: "a", value: 1 },
        ],
        options,
      ).ok,
      false,
    );
    const v1 = approval.validate(
      [
        { optionId: "a", value: 1 },
        { optionId: "b", value: 1 },
      ],
      options,
    );
    const v2 = approval.validate([{ optionId: "b", value: 1 }], options);
    assert.ok(v1.ok && v2.ok);
    const tally = approval.tally([v1.pairs, v2.pairs], options);
    assert.equal(tally.totalVotes, 2);
    assert.equal(tally.counts.find((c) => c.optionId === "b")?.share, 1);
    assert.equal(tally.counts.find((c) => c.optionId === "a")?.share, 0.5);
  });

  it("validates contiguous ranks, maxSelections, and runs IRV elimination rounds", () => {
    const ranked = getVoteMethod("ranked")!;
    assert.equal(
      ranked.validate(
        [
          { optionId: "a", value: 1 },
          { optionId: "b", value: 3 },
        ],
        options,
      ).ok,
      false,
    );
    assert.equal(
      ranked.validate(
        [
          { optionId: "a", value: 1 },
          { optionId: "b", value: 2 },
        ],
        options,
        {
          maxSelections: 1,
        },
      ).ok,
      false,
    );
    const ballots: VotePair[][] = [
      [{ optionId: "a", value: 1 }],
      [{ optionId: "a", value: 1 }],
      [{ optionId: "b", value: 1 }],
      [{ optionId: "b", value: 1 }],
      [
        { optionId: "c", value: 1 },
        { optionId: "b", value: 2 },
      ],
    ];
    const tally = ranked.tally(ballots, options);
    assert.equal(tally.totalVotes, 5);
    assert.equal(tally.methodResults.winnerOptionId, "b");
    assert.equal(tally.methodResults.rounds?.length, 2);
    assert.equal(tally.methodResults.rounds?.[0]?.eliminatedOptionId, "c");
    assert.equal(tally.methodResults.rounds?.[1]?.winnerOptionId, "b");
  });

  it("validates score bounds and computes averages and distributions", () => {
    const score = getVoteMethod("score")!;
    const params = { minScore: 1, maxScore: 5 };
    assert.equal(
      score.validate([{ optionId: "a", value: 6 }], options, params).ok,
      false,
    );
    assert.equal(
      score.validate([{ optionId: "a", value: 0 }], options, params).ok,
      false,
    );
    const tally = score.tally(
      [
        [
          { optionId: "a", value: 5 },
          { optionId: "b", value: 2 },
        ],
        [
          { optionId: "a", value: 3 },
          { optionId: "b", value: 4 },
        ],
        [{ optionId: "other", value: 1 }],
      ],
      [...options, { id: "other", label: "Other / Unsure" }],
      params,
    );
    const aRow = tally.counts.find((c) => c.optionId === "a");
    assert.equal(aRow?.count, 2);
    assert.equal(aRow?.average, 4);
    assert.equal(aRow?.distribution?.[5], 1);
    assert.equal(aRow?.distribution?.[3], 1);
    assert.deepEqual(
      tally.counts.find((c) => c.optionId === "other"),
      {
        optionId: "other",
        label: "Other / Unsure",
        count: 1,
      },
    );
    assert.equal(tally.rankWeights.has("other"), false);
    assert.equal(tally.methodResults.minScore, 1);
    assert.equal(tally.methodResults.maxScore, 5);
  });
});

describe("Multi-method HTTP routes (/ballot and /my-vote)", () => {
  it("submits approval, ranked, and score ballots and isolates /my-vote per voter cookie", async () => {
    const app = buildServer({ store: new InMemoryPollStore() });
    try {
      const { polls } = (
        await app.inject({ method: "GET", url: "/api/polls" })
      ).json() as {
        polls: Array<{ id: string; method: string }>;
      };
      assert.equal(
        polls.find((p) => p.id === "park-upgrade")?.method,
        "single",
      );
      assert.equal(
        polls.find((p) => p.id === "meeting-format")?.method,
        "approval",
      );
      assert.equal(
        polls.find((p) => p.id === "transit-priority")?.method,
        "ranked",
      );
      assert.equal(
        polls.find((p) => p.id === "park-satisfaction")?.method,
        "score",
      );

      const s1Res = await app.inject({
        method: "POST",
        url: "/api/polls/meeting-format/sessions",
      });
      const cookie1 = extractCookie(s1Res.headers["set-cookie"]);
      const { session: s1 } = s1Res.json() as { session: { id: string } };

      const b1Res = await postBallot(app, s1.id, cookie1, [
        { optionId: "hybrid", value: 1 },
        { optionId: "async", value: 1 },
      ]);
      assert.equal(b1Res.statusCode, 200);
      const b1Body = b1Res.json() as {
        session: { state: string; recordedBallot: VotePair[] };
        results: PollResults;
      };
      assert.equal(b1Body.session.state, "recorded");
      assert.equal(b1Body.session.recordedBallot.length, 2);
      assert.equal(b1Body.results.method, "approval");

      const myVote1 = await app.inject({
        method: "GET",
        url: "/api/polls/meeting-format/my-vote",
        headers: { cookie: cookie1 },
      });
      assert.equal(myVote1.statusCode, 200);
      assert.equal(myVote1.headers["cache-control"], "no-store");
      assert.equal(
        (myVote1.json() as { ballot: VotePair[] | null }).ballot?.length,
        2,
      );

      // Unauthenticated and second authenticated voter both see ballot: null.
      const myVoteAnon = await app.inject({
        method: "GET",
        url: "/api/polls/meeting-format/my-vote",
      });
      assert.equal(
        (myVoteAnon.json() as { ballot: VotePair[] | null }).ballot,
        null,
      );
      const s2Res = await app.inject({
        method: "POST",
        url: "/api/polls/meeting-format/sessions",
      });
      const cookie2 = extractCookie(s2Res.headers["set-cookie"]);
      const myVoteOther = await app.inject({
        method: "GET",
        url: "/api/polls/meeting-format/my-vote",
        headers: { cookie: cookie2 },
      });
      assert.equal(
        (myVoteOther.json() as { ballot: VotePair[] | null }).ballot,
        null,
      );

      // Replacing voter 1's ballot keeps totalVotes at 1.
      const b1Replace = await postBallot(app, s1.id, cookie1, [
        { optionId: "in-person", value: 1 },
      ]);
      assert.equal(b1Replace.statusCode, 200);
      assert.equal(
        (b1Replace.json() as { results: PollResults }).results.totalVotes,
        1,
      );

      // Ranked poll over HTTP: verifies IRV rounds and winnerOptionId.
      const sRankRes = await app.inject({
        method: "POST",
        url: "/api/polls/transit-priority/sessions",
      });
      const cookieRank = extractCookie(sRankRes.headers["set-cookie"]);
      const { session: sRank } = sRankRes.json() as { session: { id: string } };
      const rankRes = await postBallot(app, sRank.id, cookieRank, [
        { optionId: "bike-lanes", value: 1 },
        { optionId: "bus-freq", value: 2 },
      ]);
      assert.equal(rankRes.statusCode, 200);
      const rankBody = rankRes.json() as { results: PollResults };
      assert.equal(rankBody.results.methodResults.winnerOptionId, "bike-lanes");
      assert.equal(rankBody.results.methodResults.rounds?.length, 1);

      // Score poll: out-of-range 400, valid 200, wrong voter 403, unknown ids 404.
      const sScoreRes = await app.inject({
        method: "POST",
        url: "/api/polls/park-satisfaction/sessions",
      });
      const cookieScore = extractCookie(sScoreRes.headers["set-cookie"]);
      const { session: sScore } = sScoreRes.json() as {
        session: { id: string };
      };
      assert.equal(
        (
          await postBallot(app, sScore.id, cookieScore, [
            { optionId: "trails", value: 9 },
          ])
        ).statusCode,
        400,
      );
      const okScore = await postBallot(app, sScore.id, cookieScore, [
        { optionId: "trails", value: 5 },
        { optionId: "parks", value: 4 },
      ]);
      assert.equal(okScore.statusCode, 200);
      assert.equal(
        (okScore.json() as { results: PollResults }).results.counts.find(
          (c) => c.optionId === "trails",
        )?.average,
        5,
      );
      const mixedOther = await postBallot(app, sScore.id, cookieScore, [
        { optionId: "trails", value: 5 },
        { optionId: "other", value: 1 },
      ]);
      assert.equal(mixedOther.statusCode, 400);
      assert.deepEqual(mixedOther.json(), {
        error: "Other / Unsure can't be combined with other answers.",
      });
      const exclusiveOther = await postBallot(app, sScore.id, cookieScore, [
        { optionId: "other", value: 1 },
      ]);
      assert.equal(exclusiveOther.statusCode, 200);
      const scoreResults = await app.inject({
        method: "GET",
        url: "/api/polls/park-satisfaction/results",
      });
      assert.equal(scoreResults.statusCode, 200);
      assert.deepEqual(
        (scoreResults.json() as { results: PollResults }).results.counts.find(
          (c) => c.optionId === "other",
        ),
        { optionId: "other", label: "Other / Unsure", count: 1 },
      );
      assert.equal(
        (
          await postBallot(app, sScore.id, "poll_voter_id=someone-else", [
            { optionId: "trails", value: 3 },
          ])
        ).statusCode,
        403,
      );
      assert.equal(
        (
          await postBallot(app, "does-not-exist", cookieScore, [
            { optionId: "trails", value: 3 },
          ])
        ).statusCode,
        404,
      );
      assert.equal(
        (
          await app.inject({
            method: "GET",
            url: "/api/polls/does-not-exist/my-vote",
          })
        ).statusCode,
        404,
      );
    } finally {
      await app.close();
    }
  });

  it("returns 409 on /ballot while a chat message is in flight on the session", async () => {
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let releaseLlm: () => void = () => {};
    const blockingLlm: LlmAdapter = {
      categorizeTurn: () => {
        markStarted();
        return new Promise((resolve) => {
          releaseLlm = () =>
            resolve({
              reply: "ok",
              proposal: null,
              usage: {
                inputTokens: 1,
                outputTokens: 1,
                estimatedCostUsd: 0,
                model: "stub",
              },
            });
        });
      },
    };
    const app = buildServer({ llm: blockingLlm });
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/sessions",
      });
      const cookie = extractCookie(created.headers["set-cookie"]);
      const { session } = created.json() as { session: { id: string } };
      const pendingMsg = app.inject({
        method: "POST",
        url: `/api/sessions/${session.id}/messages`,
        headers: { cookie },
        payload: { content: "Still thinking..." },
      });
      await started;
      const conflict = await app.inject({
        method: "POST",
        url: `/api/sessions/${session.id}/ballot`,
        headers: { cookie },
        payload: { pairs: [{ optionId: "lighting", value: 1 }] },
      });
      assert.equal(conflict.statusCode, 409);
      releaseLlm();
      await pendingMsg;
    } finally {
      await app.close();
    }
  });
});
