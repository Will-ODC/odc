import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import {
  buildServer,
  createDraftProvider,
  draftSchema,
  InMemoryPollStore,
  matchQuestion,
  RECENT_POLL_LIMIT,
  type ServerDeps,
} from "../src/index.js";
import { createPulseCookies } from "../src/pulse-session.js";

const ORIGIN = "https://poll.example";
const AUTH = {
  origin: ORIGIN,
  secure: true,
  secret: "fixture-secret",
  webOrigin: "https://pulse.example",
  apiOrigin: "https://pulse.example",
  bearer: "fixture-bearer",
};
const COOKIES = createPulseCookies(AUTH);
const MEMBER_A = COOKIES.issueSession("a".repeat(43)).split(";")[0]!;
const IDEA = "Should the museum open on Sunday?";
const DRAFT = {
  title: "Museum hours",
  prompt: IDEA,
  method: "score" as const,
  labels: ["Yes", "No"],
};

async function setup(t: TestContext, overrides: ServerDeps = {}) {
  const store = new InMemoryPollStore([]);
  const app = buildServer({
    auth: AUTH,
    store,
    makeDraft: createDraftProvider({}),
    ...overrides,
  });
  t.after(() => app.close());
  const post = (url: string, payload: object, sessionCookie = MEMBER_A) =>
    app.inject({
      url,
      method: "POST",
      headers: { origin: ORIGIN, cookie: sessionCookie },
      payload,
    });
  const nonce = randomUUID();
  const sessionRes = await post("/api/poll-drafts/session", { nonce });
  assert.equal(sessionRes.statusCode, 200);
  assert.equal(sessionRes.headers["cache-control"], "no-store");
  const { proof } = sessionRes.json<{ proof: string }>();
  const editor = { nonce, proof };
  const publishBody = {
    ...editor,
    draft: DRAFT,
    requestId: randomUUID(),
    confirmed: true as const,
  };
  return { app, post, editor, publishBody, store };
}

describe("Q-047 poll creation routes", () => {
  it("returns 404 on anonymous deployments", async (t) => {
    const app = buildServer({ auth: null, store: new InMemoryPollStore([]) });
    t.after(() => app.close());
    for (const url of [
      "/api/poll-drafts/session",
      "/api/poll-drafts",
      "/api/polls",
    ]) {
      const res = await app.inject({ method: "POST", url, payload: {} });
      assert.equal(res.statusCode, 404);
    }
  });

  it("enforces origin, session, proof binding and validation before calling provider", async (t) => {
    let calls = 0;
    const { app, post, editor, publishBody, store } = await setup(t, {
      makeDraft: async (input) => {
        calls += 1;
        return createDraftProvider({})(input);
      },
    });
    assert.equal(
      (await post("/api/poll-drafts", { ...editor, idea: IDEA }, ""))
        .statusCode,
      401,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/poll-drafts",
          headers: { cookie: MEMBER_A },
          payload: { ...editor, idea: IDEA },
        })
      ).statusCode,
      403,
    );
    const memberB = COOKIES.issueSession("b".repeat(43)).split(";")[0]!;
    const changedDraft = await post(
      "/api/poll-drafts",
      { ...editor, idea: IDEA },
      memberB,
    );
    assert.equal(changedDraft.statusCode, 409);
    assert.equal(changedDraft.json().error, "session_changed");
    const changedPublish = await post("/api/polls", publishBody, memberB);
    assert.equal(changedPublish.statusCode, 409);
    assert.equal(changedPublish.json().error, "session_changed");
    assert.equal(calls, 0);

    const draftRes = await post("/api/poll-drafts", { ...editor, idea: IDEA });
    assert.equal(draftRes.statusCode, 200);
    assert.equal(draftRes.headers["cache-control"], "no-store");
    assert.equal(draftRes.json().draft.prompt, IDEA);
    assert.equal(calls, 1);
    assert.equal(store.listPolls().length, 0);

    for (const bad of [
      { confirmed: false },
      { createdBy: "admin" },
      { draft: { ...DRAFT, labels: ["Yes", " yes "] } },
      { draft: { ...DRAFT, labels: ["Yes", "Other / Unsure"] } },
      { draft: { ...DRAFT, prompt: "???" } },
    ]) {
      assert.equal(
        (await post("/api/polls", { ...publishBody, ...bad })).statusCode,
        400,
      );
    }
  });

  it("publishes atomically, handles retries and dedup, omits creator publicly, and works with cards/voting", async (t) => {
    const { app, post, editor, publishBody, store } = await setup(t);
    const pub = await post("/api/polls", publishBody);
    assert.equal(pub.statusCode, 200);
    const { id } = pub.json<{ id: string }>();
    const poll = store.getPoll(id)!;
    assert.equal(poll.createdBy, "pulse:" + "a".repeat(43));
    assert.equal(poll.options.at(-1)?.id, "other");
    assert.equal(poll.options.at(-1)?.label, "Other / Unsure");
    assert.equal(poll.methodParams?.minScore, 1);
    assert.equal(poll.methodParams?.maxScore, 5);

    // Retry after voter added an extra option still succeeds idempotently.
    store.addOption(id, { label: "Only in summer" });
    assert.equal((await post("/api/polls", publishBody)).json().id, id);

    // Reusing the same requestId with modified content returns 409 request_reused.
    const reused = await post("/api/polls", {
      ...publishBody,
      draft: { ...DRAFT, method: "single" },
    });
    assert.equal(reused.statusCode, 409);
    assert.equal(reused.json().error, "request_reused");

    // Exact normalized match blocks even with distinctFrom.
    const clash = await post("/api/polls", {
      ...publishBody,
      requestId: randomUUID(),
      distinctFrom: id,
    });
    assert.equal(clash.statusCode, 409);
    assert.deepEqual(clash.json(), {
      error: "duplicate",
      match: { id, prompt: IDEA },
    });
    assert.equal(
      (await post("/api/poll-drafts", { ...editor, idea: IDEA.toUpperCase() }))
        .statusCode,
      409,
    );

    // Similar wording surfaces match and succeeds once acknowledged via distinctFrom.
    const similar = IDEA.replace("Sunday", "Saturday");
    const simRes = await post("/api/poll-drafts", { ...editor, idea: similar });
    assert.equal(simRes.statusCode, 409);
    assert.deepEqual(simRes.json(), {
      error: "similar",
      match: { id, prompt: IDEA },
    });
    assert.equal(
      (
        await post("/api/poll-drafts", {
          ...editor,
          idea: similar,
          distinctFrom: id,
        })
      ).statusCode,
      200,
    );

    // Public list omits creator, starts at 0 votes, and cards work for new poll IDs.
    const listed = await app.inject("/api/polls");
    assert.equal(listed.statusCode, 200);
    assert.ok(!listed.body.includes("createdBy"));
    assert.ok(!listed.body.includes("pulse:"));
    assert.equal(listed.json().polls[0].totalVotes, 0);
    const cards = await app.inject(`/api/polls/${id}/cards`);
    assert.equal(cards.statusCode, 200);
  });

  it("fails closed on unsafe content or unavailable screening without persisting", async (t) => {
    const { post, publishBody, store } = await setup(t);
    const unsafe = await post("/api/polls", {
      ...publishBody,
      draft: { ...DRAFT, labels: ["Yes", "Kill them"] },
    });
    assert.equal(unsafe.statusCode, 422);
    assert.deepEqual(unsafe.json(), { error: "poll_rejected" });
    assert.equal(store.listPolls().length, 0);

    const outage = await setup(t, {
      moderation: {
        screenComment: () => {
          throw new Error("internal screening secret");
        },
      },
    });
    const outRes = await outage.post("/api/polls", outage.publishBody);
    assert.equal(outRes.statusCode, 503);
    assert.deepEqual(outRes.json(), { error: "screening_unavailable" });
    assert.equal(outage.store.listPolls().length, 0);
  });

  it("bounds requests per account per minute and hides provider errors", async (t) => {
    let clock = 1_700_000_000_000;
    const { post, editor } = await setup(t, {
      now: () => clock,
      makeDraft: async () => {
        throw new Error("provider secret leak");
      },
    });
    for (let i = 0; i < 10; i++) {
      const res = await post("/api/poll-drafts", { ...editor, idea: IDEA });
      assert.equal(res.statusCode, 503);
      assert.deepEqual(res.json(), { error: "draft_unavailable" });
    }
    const limited = await post("/api/poll-drafts", { ...editor, idea: IDEA });
    assert.equal(limited.statusCode, 429);
    assert.deepEqual(limited.json(), { error: "rate_limited" });

    // Window resets after 60s.
    clock += 60_000;
    assert.equal(
      (await post("/api/poll-drafts", { ...editor, idea: IDEA })).statusCode,
      503,
    );
  });

  it("validates provider output, caps stream size, and sends only the idea", async () => {
    const env = { POLL_AGENT_API_KEY: "test-key" };
    const provider = (output: unknown) =>
      createDraftProvider(env, async (_, init) => {
        assert.equal(init?.redirect, "error");
        assert.ok(init?.signal);
        const request = JSON.parse(String(init?.body));
        assert.deepEqual(request.messages.slice(1), [
          { role: "user", content: IDEA },
        ]);
        return Response.json({
          choices: [{ message: { content: JSON.stringify(output) } }],
        });
      });

    assert.deepEqual(await provider(DRAFT)(IDEA), DRAFT);
    await assert.rejects(provider({ ...DRAFT, method: "other" })(IDEA));
    await assert.rejects(
      provider({ ...DRAFT, labels: ["Other / Unsure", "Yes"] })(IDEA),
    );
    const oversized = createDraftProvider(env, async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify(DRAFT) } }],
        padding: "x".repeat(40_000),
      }),
    );
    await assert.rejects(oversized(IDEA), /draft_response_too_large/);
    assert.equal(
      draftSchema.safeParse({ ...DRAFT, labels: ["Yes", "Yes!"] }).success,
      false,
    );
  });

  it("enforces the 100-poll newest-first window, negation handling, and unacknowledged newer matches", () => {
    const store = new InMemoryPollStore([]);
    for (let i = 0; i <= RECENT_POLL_LIMIT; i++) {
      store.createPoll({
        id: String(i),
        title: "Hours",
        prompt: `${IDEA} ${i}`,
        method: "single",
        options: [],
      });
    }
    const recent = store.recentQuestions();
    assert.equal(recent.length, RECENT_POLL_LIMIT);
    assert.equal(recent[0]?.id, String(RECENT_POLL_LIMIT));
    assert.equal(
      recent.some((p) => p.id === "0"),
      false,
    );

    // Negation triggers similar (clarifiable), not duplicate (blocked).
    assert.equal(
      matchQuestion(
        [{ id: "a", prompt: IDEA }],
        IDEA.replace("open", "not open"),
      )?.error,
      "similar",
    );

    // Acknowledging one similar poll still flags a second unacknowledged similar poll or exact match.
    const twoSimilar = [
      { id: "older", prompt: "Should the museum open on Saturday?" },
      { id: "newer", prompt: "Should the museum open on Friday?" },
    ];
    assert.deepEqual(matchQuestion(twoSimilar, IDEA, "older"), {
      error: "similar",
      match: twoSimilar[1],
    });
    assert.deepEqual(
      matchQuestion(
        [
          { id: "sim", prompt: "Should the museum open on Saturday?" },
          { id: "exact", prompt: IDEA },
        ],
        IDEA,
      ),
      { error: "duplicate", match: { id: "exact", prompt: IDEA } },
    );
  });
});

it("a draft made without a provider ends its title on a whole word", async () => {
  const draft = createDraftProvider({});
  const long =
    "Should the city museum stay open later on Sundays during summer?";
  const sixty = `${"a".repeat(29)} ${"b".repeat(30)}`;
  for (const [idea, title] of [
    [IDEA, IDEA],
    [long, "Should the city museum stay open later on Sundays during"],
    [`${sixty} more`, sixty],
    [`- ${"a".repeat(80)}`, `- ${"a".repeat(58)}`],
    [
      `${"?".repeat(45)} ${"a".repeat(30)}`,
      `${"?".repeat(45)} ${"a".repeat(14)}`,
    ],
  ] as const) {
    const made = await draft(idea);
    assert.equal(made.title, title);
    assert.equal(made.prompt, idea);
  }
});
