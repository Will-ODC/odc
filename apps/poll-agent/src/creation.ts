import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ModerationService } from "./comments.js";
import {
  cleanText,
  createDraftProvider,
  draftSchema,
  type DraftGenerator,
} from "./draft-provider.js";
import { matchQuestion } from "./poll-matches.js";
import type { PulseConfig, PulseCookies } from "./pulse-session.js";
import type { PollStore } from "./store.js";

const BODY_LIMIT = 8_192;
const RATE_LIMIT_MAX = 10;
const RATE_WINDOW_MS = 60_000;

const editorSchema = z.object({ nonce: z.string().uuid() }).strict();
const submissionSchema = editorSchema.extend({
  proof: z.string().min(1).max(200),
  distinctFrom: z.string().min(1).max(100).optional(),
});
const generateSchema = submissionSchema.extend({ idea: cleanText(300, 5) });
const publishSchema = submissionSchema.extend({
  requestId: z.string().uuid(),
  confirmed: z.literal(true),
  draft: draftSchema,
});

function proofsMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerCreationRoutes(
  app: FastifyInstance,
  auth: PulseConfig,
  cookies: PulseCookies,
  store: PollStore,
  moderation: ModerationService,
  makeDraft: DraftGenerator = createDraftProvider(),
  now: () => number = Date.now,
): void {
  const hits = new Map<string, number>();
  let resetAt = 0;

  app.register(async (api) => {
    api.addHook("onRequest", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (req.headers.origin !== auth.origin) {
        return reply.code(403).send({ error: "invalid_origin" });
      }
      if (!cookies.session.read(req)) {
        return reply.code(401).send({ error: "sign_in_required" });
      }
    });

    const proofFor = (
      nonce: string,
      session: { iat: number; accountRef: string },
    ) =>
      createHmac("sha256", auth.secret)
        .update(
          "poll-agent:editor:v1:" +
            JSON.stringify([nonce, session.iat, session.accountRef]),
        )
        .digest("base64url");

    const takeQuota = (path: string, creator: string): boolean => {
      const current = now();
      if (current >= resetAt) {
        hits.clear();
        resetAt = current + RATE_WINDOW_MS;
      }
      const key = `${path}:${creator}`;
      const count = hits.get(key) ?? 0;
      if (count >= RATE_LIMIT_MAX) return false;
      hits.set(key, count + 1);
      return true;
    };

    api.post(
      "/api/poll-drafts/session",
      { bodyLimit: BODY_LIMIT },
      async (req, reply) => {
        const session = cookies.session.read(req);
        if (!session) {
          return reply.code(401).send({ error: "sign_in_required" });
        }
        const parsed = editorSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: "invalid_poll" });
        }
        return { proof: proofFor(parsed.data.nonce, session) };
      },
    );

    api.post(
      "/api/poll-drafts",
      { bodyLimit: BODY_LIMIT },
      async (req, reply) => {
        const session = cookies.session.read(req);
        if (!session) {
          return reply.code(401).send({ error: "sign_in_required" });
        }
        const parsed = generateSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: "invalid_poll" });
        }
        const { nonce, proof, idea, distinctFrom } = parsed.data;
        if (!proofsMatch(proof, proofFor(nonce, session))) {
          return reply.code(409).send({ error: "session_changed" });
        }
        const creator = `pulse:${session.accountRef}`;
        if (!takeQuota("/api/poll-drafts", creator)) {
          return reply.code(429).send({ error: "rate_limited" });
        }
        const conflict = matchQuestion(
          await store.recentQuestions(),
          idea,
          distinctFrom,
        );
        if (conflict) return reply.code(409).send(conflict);
        try {
          const draft = draftSchema.parse(await makeDraft(idea));
          return { draft };
        } catch (err) {
          req.log.warn(
            { errName: err instanceof Error ? err.name : "Error" },
            "poll_draft_unavailable",
          );
          return reply.code(503).send({ error: "draft_unavailable" });
        }
      },
    );

    api.post("/api/polls", { bodyLimit: BODY_LIMIT }, async (req, reply) => {
      const session = cookies.session.read(req);
      if (!session) {
        return reply.code(401).send({ error: "sign_in_required" });
      }
      const parsed = publishSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_poll" });
      }
      const { nonce, proof, requestId, draft, distinctFrom } = parsed.data;
      if (!proofsMatch(proof, proofFor(nonce, session))) {
        return reply.code(409).send({ error: "session_changed" });
      }
      const creator = `pulse:${session.accountRef}`;
      if (!takeQuota("/api/polls", creator)) {
        return reply.code(429).send({ error: "rate_limited" });
      }
      const { title, prompt, labels, method } = draft;
      try {
        const review = await moderation.screenComment(
          [title, prompt, ...labels].join("\n"),
        );
        if (!review.allowed) {
          return reply.code(422).send({ error: "poll_rejected" });
        }
      } catch (err) {
        req.log.warn(
          { errName: err instanceof Error ? err.name : "Error" },
          "poll_screening_unavailable",
        );
        return reply.code(503).send({ error: "screening_unavailable" });
      }
      // Stable opaque ID scoped to creator + requestId makes retries safe
      // across restarts and secret rotation.
      const id = createHash("sha256")
        .update(JSON.stringify([creator, requestId]))
        .digest("hex");
      const options = [...labels, "Other / Unsure"].map((label, idx) => ({
        id: idx === labels.length ? "other" : `initial_${idx}`,
        label,
        description: label,
        keywords: [label.toLowerCase()],
      }));
      const conflict = await store.publishPoll(
        {
          id,
          title,
          prompt,
          method,
          category: "community",
          createdBy: creator,
          options,
          ...(method === "score"
            ? { methodParams: { minScore: 1, maxScore: 5 } }
            : {}),
        },
        distinctFrom,
      );
      if (conflict) return reply.code(409).send(conflict);
      return { id };
    });
  });
}
