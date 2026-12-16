import type { FastifyInstance, onRequestAsyncHookHandler } from "fastify";
import { z } from "zod";
import type { CommentSort, ModerationService } from "./comments.js";
import type {
  AnonymousIdentityResolver,
  CallerIdentityResolver,
} from "./http-auth.js";
import type { PollStore } from "./store.js";

const CommentSortSchema = z.enum(["balanced", "trending", "random"]);

const CreateCommentBodySchema = z.object({
  content: z.string().trim().min(3).max(600),
  optionId: z.string().trim().min(1).max(80).nullable().optional(),
  anonymous: z.boolean().optional(),
  authorLabel: z.string().trim().min(1).max(40).optional(),
});

interface CommentRouteDeps {
  store: PollStore;
  commentModeration: ModerationService;
  callerIdentity: CallerIdentityResolver;
  anonymous: AnonymousIdentityResolver;
  gateWrite: onRequestAsyncHookHandler;
  framing: string;
}

export function registerCommentRoutes(
  app: FastifyInstance,
  {
    store,
    commentModeration,
    callerIdentity,
    anonymous,
    gateWrite,
    framing,
  }: CommentRouteDeps,
): void {
  app.get<{
    Params: { pollId: string };
    Querystring: { sort?: unknown };
  }>("/api/polls/:pollId/comments", async (req, reply) => {
    const rawSort =
      req.query.sort === undefined
        ? "balanced"
        : typeof req.query.sort === "string"
          ? req.query.sort.trim() || "balanced"
          : null;
    const parsedSort = CommentSortSchema.safeParse(rawSort);
    if (!parsedSort.success) {
      return reply
        .code(400)
        .send({ error: "sort must be balanced, trending, or random" });
    }
    const sort: CommentSort = parsedSort.data;
    const comments = await store.listComments(req.params.pollId, sort);
    if (!comments) {
      return reply.code(404).send({ error: "Poll not found" });
    }
    const voterId = callerIdentity.readVoterId(req);
    const endorsedCommentIds = voterId
      ? await store.getEndorsedCommentIds(req.params.pollId, voterId)
      : [];
    reply.header("Cache-Control", "no-store");
    return {
      pollId: req.params.pollId,
      sort,
      framing,
      comments,
      endorsedCommentIds,
    };
  });

  app.post<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/comments",
    { onRequest: gateWrite },
    async (req, reply) => {
      const poll = await store.getPoll(req.params.pollId);
      if (!poll) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const parsed = CreateCommentBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error:
            "Invalid comment payload (comment must be 3 to 600 characters)",
        });
      }
      if (
        parsed.data.optionId &&
        !poll.options.some((opt) => opt.id === parsed.data.optionId)
      ) {
        return reply.code(400).send({ error: "Option not found on this poll" });
      }
      const anonymous = parsed.data.anonymous ?? false;
      const textToScreen =
        !anonymous && parsed.data.authorLabel
          ? `${parsed.data.authorLabel}\n${parsed.data.content}`
          : parsed.data.content;
      let decision;
      try {
        decision = await commentModeration.screenComment(textToScreen);
      } catch {
        return reply.code(503).send({
          error: "Moderation service temporarily unavailable; please retry",
        });
      }
      if (!decision.allowed) {
        return reply.code(422).send({
          error: decision.reason,
          category: decision.category,
        });
      }
      const comment = await store.addComment(poll.id, {
        ...(req.pulseVoterId ? { voterId: req.pulseVoterId } : {}),
        content: parsed.data.content,
        optionId: parsed.data.optionId ?? null,
        anonymous,
        ...(parsed.data.authorLabel !== undefined
          ? { authorLabel: parsed.data.authorLabel }
          : {}),
      });
      return reply.code(201).send({ comment });
    },
  );

  app.post<{ Params: { pollId: string; commentId: string } }>(
    "/api/polls/:pollId/comments/:commentId/endorse",
    { onRequest: gateWrite },
    async (req, reply) => {
      if (!(await store.getPoll(req.params.pollId))) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      if (!(await store.hasComment(req.params.pollId, req.params.commentId))) {
        return reply.code(404).send({ error: "Comment not found" });
      }
      const voterId =
        req.pulseVoterId ?? anonymous.getOrAssignVoterId(req, reply);
      const updated = await store.endorseComment(
        req.params.pollId,
        req.params.commentId,
        voterId,
      );
      if (!updated) {
        return reply.code(404).send({ error: "Comment not found" });
      }
      return updated;
    },
  );
}
