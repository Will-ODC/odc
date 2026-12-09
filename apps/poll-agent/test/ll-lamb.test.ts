import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  createDefaultLlmAdapter,
  decideCategoryWithLlLamb,
  InMemoryPollStore,
  LlLambLlmAdapter,
} from "../src/index.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("LlLambLlmAdapter", () => {
  it("parses fragmented SSE streams, generated_file attachments, and structured_result", async () => {
    const store = new InMemoryPollStore();
    const poll = store.getPoll("park-upgrade");
    assert.ok(poll);

    globalThis.fetch = (async () =>
      sseResponse([
        'event: info\ndata: {"schema_version":"1","run_id":"r1","model":"gemini-flash"}\n\n',
        'event: output\ndata: {"schema_version":"1","run_id":"r1","delta":"Hel',
        'lo"}\n\nevent: generated_file\ndata: {"schema_version":"1","run_id":"r1","file":{"file_id":"file_chart_1","name":"results.png","media_type":"image/png","size_bytes":2048}}\n\n',
        'event: complete\ndata: {"schema_version":"1","run_id":"r1","status":"completed","structured_result_available":true,"structured_result":{"reply":"Looks like trail lighting.","proposal":{"optionId":"lighting","summary":"Prefers night trail lighting."}},"usage":{"prompt_tokens":100,"completion_tokens":20},"cost":0.0001}\n\n',
      ])) as typeof fetch;

    const adapter = new LlLambLlmAdapter({
      apiKey: "test-key",
      baseUrl: "https://ll.lambapi.com",
      agentId: "agent_123",
    });
    const res = await adapter.categorizeTurn({
      poll,
      messages: [
        { role: "user", content: "Trail lights please", createdAt: "" },
      ],
    });

    assert.equal(res.reply, "Looks like trail lighting.");
    assert.equal(res.proposal?.optionId, "lighting");
    assert.equal(res.attachments?.length, 1);
    assert.equal(res.attachments?.[0]?.url, "/api/media/file_chart_1");
    assert.equal(res.usage.model, "gemini-flash");
  });

  it("rejects SSE stream EOF without a terminal frame", async () => {
    const poll = new InMemoryPollStore().getPoll("park-upgrade");
    assert.ok(poll);

    globalThis.fetch = (async () =>
      sseResponse([
        'event: output\ndata: {"schema_version":"1","run_id":"r1","delta":"cut off"}\n\n',
      ])) as typeof fetch;

    const adapter = new LlLambLlmAdapter({
      apiKey: "test-key",
      baseUrl: "https://ll.lambapi.com",
      agentId: "agent_123",
    });
    await assert.rejects(
      () => adapter.categorizeTurn({ poll, messages: [] }),
      /without a terminal event/,
    );
  });

  it("handles Webhook Agent HTTP 200 with success: false as an error", async () => {
    const poll = new InMemoryPollStore().getPoll("park-upgrade");
    assert.ok(poll);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ success: false, error: "Balance depleted" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      )) as typeof fetch;

    const adapter = new LlLambLlmAdapter({
      apiKey: "test-key",
      baseUrl: "https://ll.lambapi.com",
      webhookId: "wh_1",
    });
    await assert.rejects(
      () => adapter.categorizeTurn({ poll, messages: [] }),
      /Balance depleted/,
    );
  });

  it("decodes Decisions API v2 choice answers and selects LlLambLlmAdapter from env", async () => {
    const poll = new InMemoryPollStore().getPoll("park-upgrade");
    assert.ok(poll);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          schema_version: 2,
          result: {
            answers: {
              category: {
                type: "choice",
                choice: "dog-park",
                confidence: 0.91,
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const decision = await decideCategoryWithLlLamb({
      config: { apiKey: "k", baseUrl: "https://ll.lambapi.com" },
      poll,
      voterText: "We really need a fenced dog park",
      idempotencyKey: "test-key-1",
    });
    assert.equal(decision.choice, "dog-park");
    assert.equal(decision.confidence, 0.91);

    const adapter = createDefaultLlmAdapter({
      ON_STEP_API_KEY: "k",
      ON_STEP_AGENT_ID: "agent_1",
    });
    assert.ok(adapter instanceof LlLambLlmAdapter);
  });
});
