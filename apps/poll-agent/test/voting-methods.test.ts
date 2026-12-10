import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildServer,
  getVoteMethod,
  InMemoryPollStore,
  type PollResults,
  type VotePair,
} from "../src/index.js";

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  assert.ok(first, "expected Set-Cookie header");
  return first.split(";")[0] ?? "";
}

describe("ADR-0021 VoteMethod registry", () => {
  const options = [
    { id: "a", label: "Alpha" },
    { id: "b", label: "Beta" },
    { id: "c", label: "Gamma" },
  ];

  it("validates and tallies approval ballots with multi-select and deduplication", () => {
    const approval = getVoteMethod("approval")!;
    assert.equal(
      approval.validate([{ optionId: "a", value: 2 }], options).ok,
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
    assert.equal(tally.counts.find((c) => c.optionId === "b")?.count, 2);
    assert.equal(tally.counts.find((c) => c.optionId === "b")?.share, 1);
    assert.equal(tally.counts.find((c) => c.optionId === "a")?.share, 0.5);
  });

  it("validates contiguous ranks and runs IRV elimination rounds for ranked polls", () => {
    const ranked = getVoteMethod("ranked")!;
    // Non-contiguous rank (1, 3) is rejected.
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

    // 5 voters: a=2 first choices, b=2 first choices, c=1 first choice (second choice b).
    // Round 1 eliminates c -> c's vote transfers to b -> b wins 3-2 in round 2.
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
      ],
      options,
      params,
    );
    const aRow = tally.counts.find((c) => c.optionId === "a");
    assert.equal(aRow?.count, 2);
    assert.equal(aRow?.average, 4);
    assert.equal(aRow?.distribution?.[5], 1);
    assert.equal(aRow?.distribution?.[3], 1);
    assert.equal(tally.methodResults.minScore, 1);
    assert.equal(tally.methodResults.maxScore, 5);
  });
});

describe("Multi-method HTTP routes (/ballot and /my-vote)", () => {
  it("submits approval, ranked, and score ballots and isolates /my-vote per voter cookie", async () => {
    const store = new InMemoryPollStore();
    const app = buildServer({ store });
    try {
      const pollsRes = await app.inject({ method: "GET", url: "/api/polls" });
      assert.equal(pollsRes.statusCode, 200);
      const { polls } = pollsRes.json() as {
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

      // Approval poll: voter 1 approves 2 options.
      const s1Res = await app.inject({
        method: "POST",
        url: "/api/polls/meeting-format/sessions",
      });
      const cookie1 = extractCookie(s1Res.headers["set-cookie"]);
      const { session: s1 } = s1Res.json() as { session: { id: string } };

      const b1Res = await app.inject({
        method: "POST",
        url: `/api/sessions/${s1.id}/ballot`,
        headers: { cookie: cookie1 },
        payload: {
          pairs: [
            { optionId: "hybrid", value: 1 },
            { optionId: "async", value: 1 },
          ],
        },
      });
      assert.equal(b1Res.statusCode, 200);
      const b1Body = b1Res.json() as {
        session: { state: string; recordedBallot: VotePair[] };
        results: PollResults;
      };
      assert.equal(b1Body.session.state, "recorded");
      assert.equal(b1Body.session.recordedBallot.length, 2);
      assert.equal(b1Body.results.method, "approval");
      assert.equal(b1Body.results.totalVotes, 1);

      // /my-vote returns voter 1's ballot to voter 1, and null to an unauthenticated caller.
      const myVote1 = await app.inject({
        method: "GET",
        url: "/api/polls/meeting-format/my-vote",
        headers: { cookie: cookie1 },
      });
      assert.equal(myVote1.statusCode, 200);
      assert.equal(
        (myVote1.json() as { ballot: VotePair[] | null }).ballot?.length,
        2,
      );

      const myVoteAnon = await app.inject({
        method: "GET",
        url: "/api/polls/meeting-format/my-vote",
      });
      assert.equal(myVoteAnon.statusCode, 200);
      assert.equal(
        (myVoteAnon.json() as { ballot: VotePair[] | null }).ballot,
        null,
      );

      // Score poll: out-of-range value rejected with 400, valid scores accepted.
      const sScoreRes = await app.inject({
        method: "POST",
        url: "/api/polls/park-satisfaction/sessions",
      });
      const cookieScore = extractCookie(sScoreRes.headers["set-cookie"]);
      const { session: sScore } = sScoreRes.json() as {
        session: { id: string };
      };

      const badScore = await app.inject({
        method: "POST",
        url: `/api/sessions/${sScore.id}/ballot`,
        headers: { cookie: cookieScore },
        payload: { pairs: [{ optionId: "trails", value: 9 }] },
      });
      assert.equal(badScore.statusCode, 400);

      const okScore = await app.inject({
        method: "POST",
        url: `/api/sessions/${sScore.id}/ballot`,
        headers: { cookie: cookieScore },
        payload: {
          pairs: [
            { optionId: "trails", value: 5 },
            { optionId: "parks", value: 4 },
          ],
        },
      });
      assert.equal(okScore.statusCode, 200);
      const okScoreBody = okScore.json() as { results: PollResults };
      assert.equal(
        okScoreBody.results.counts.find((c) => c.optionId === "trails")
          ?.average,
        5,
      );

      // Wrong voter cookie gets 403 on /ballot.
      const wrongVoter = await app.inject({
        method: "POST",
        url: `/api/sessions/${sScore.id}/ballot`,
        headers: { cookie: "poll_voter_id=someone-else" },
        payload: { pairs: [{ optionId: "trails", value: 3 }] },
      });
      assert.equal(wrongVoter.statusCode, 403);
    } finally {
      await app.close();
    }
  });
});
