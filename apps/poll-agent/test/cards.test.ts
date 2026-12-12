import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { z } from "zod";
import { CARD_COPY } from "../src/cards.js";
import { InMemoryPollStore, SEEDED_POLLS } from "../src/domain.js";
import { buildServer } from "../src/server.js";

const CardsSchema = z.strictObject({
  pollId: z.string(),
  articles: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        title: z.string().min(1),
        source: z.string().min(1),
        readTime: z.string().min(1),
        summary: z.string().min(1),
        body: z.string().min(1),
        url: z.url().optional(),
      }),
    )
    .max(2),
  reference: z
    .strictObject({
      label: z.string().min(1),
      url: z.url(),
      note: z.string().min(1),
    })
    .nullable(),
  copy: z.strictObject({
    hello: z.string().min(1),
    reveal: z.string().min(1),
    thanks: z.string().min(1),
    next: z.string().min(1),
  }),
});

describe("Poll cards HTTP API", () => {
  // An ID inherited by ordinary objects must behave like any other unseeded ID.
  const unseededPollId = "constructor";
  const app = buildServer({
    store: new InMemoryPollStore([
      ...SEEDED_POLLS,
      {
        id: unseededPollId,
        title: "Unseeded poll",
        prompt: "What do you think?",
        method: "single",
        options: [],
      },
    ]),
    embed: null,
  });
  let address: string;

  before(async () => {
    address = await app.listen({ host: "127.0.0.1", port: 0 });
  });
  after(() => app.close());

  function fetchCards(pollId: string, voterId = "") {
    return fetch(`${address}/api/polls/${pollId}/cards`, {
      headers: voterId ? { cookie: `poll_voter_id=${voterId}` } : {},
    });
  }

  async function readCards(pollId: string, voterId?: string) {
    const res = await fetchCards(pollId, voterId);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("set-cookie"), null);
    return CardsSchema.parse(await res.json());
  }

  it("returns relevant article content and a reference for every seeded poll", async () => {
    const articleIds = new Map([
      ["park-upgrade", "art-park-budget"],
      ["meeting-format", "art-meeting-turnout"],
      ["transit-priority", "art-transit-corridor"],
      ["park-satisfaction", "art-park-maintenance"],
      ["site-roadmap", "art-site-priorities"],
      ["app-governance", "art-community-rules"],
    ]);
    for (const { id } of SEEDED_POLLS) {
      const cards = await readCards(id);
      assert.equal(cards.pollId, id);
      assert.ok(cards.articles.length >= 1, id);
      assert.equal(cards.articles[0]?.id, articleIds.get(id));
      assert.ok(cards.reference, id);
      assert.ok(cards.copy.reveal.includes("{share}"));
      assert.ok(cards.copy.reveal.includes("{option}"));
    }
  });

  it("returns empty articles and a null reference for an unseeded poll", async () => {
    const cards = await readCards(unseededPollId);
    assert.deepEqual(cards.articles, []);
    assert.equal(cards.reference, null);
  });

  it("returns 404 for an unknown poll", async () => {
    const res = await fetchCards("missing");
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { error: "Poll not found" });
  });

  it("keeps copy stable on repeat calls and can vary it by voter", async () => {
    const pollId = "park-upgrade";
    const { copy } = await readCards(pollId, "voter-1");
    assert.deepEqual((await readCards(pollId, "voter-1")).copy, copy);
    assert.notDeepEqual((await readCards(pollId, "voter-2")).copy, copy);
    const anonymous = await readCards(pollId);
    assert.deepEqual((await readCards(pollId)).copy, anonymous.copy);
  });
});

describe("Card copy bank", () => {
  it("has at least five distinct variants under 20 words, counting each placeholder as six", () => {
    for (const [slot, variants] of Object.entries(CARD_COPY)) {
      assert.ok(new Set(variants).size >= 5, slot);
      for (const variant of variants) {
        const expanded = variant.replace(
          /\{[^{}]+\}/g,
          "one two three four five six",
        );
        assert.ok(expanded.trim().split(/\s+/).length < 20, variant);
      }
    }
  });

  it("leaves both reveal placeholders for the client", () => {
    for (const variant of CARD_COPY.reveal) {
      const placeholders = variant.match(/\{[^{}]+\}/g) ?? [];
      assert.deepEqual(placeholders.sort(), ["{option}", "{share}"], variant);
    }
  });

  it("leaves hello, thanks, and next ready to display", () => {
    for (const variant of [
      ...CARD_COPY.hello,
      ...CARD_COPY.thanks,
      ...CARD_COPY.next,
    ]) {
      assert.doesNotMatch(variant, /[{}]/);
    }
  });
});
