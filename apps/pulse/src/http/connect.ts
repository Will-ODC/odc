import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { ConnectConfig } from "../connect/config.js";
import type { ConnectStore } from "../connect/store.js";
import type { VoterStore } from "../identity/store.js";
import { AddressLimit } from "./address-limit.js";
import { requireWebOrigin } from "./origin.js";
import type { CurrentSession } from "./recent-sign-in.js";

const client = "poll-agent";
const mintPath = "/api/connect/poll-agent";
const redeemPath = "/api/connect/redeem";
const hash = (value: string) => createHash("sha256").update(value).digest();
const validState = (state: unknown): state is string =>
  typeof state === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(state);

export type ConnectOptions = ConnectConfig & {
  store: ConnectStore;
  redeemPerMinute?: number;
};

function limited(reply: FastifyReply, seconds: number) {
  return reply.header("Retry-After", seconds).code(429).send({
    error: "too_many_requests",
    message: "Too many tries just now. Try again a little later.",
  });
}

export function registerConnectRoutes(
  app: FastifyInstance,
  deps: {
    connect: ConnectOptions | undefined;
    webOrigin: string | undefined;
    voters: VoterStore;
    now: () => Date;
    currentSession: (
      request: FastifyRequest,
    ) => Promise<CurrentSession | undefined>;
    noStore: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  },
) {
  const { connect, noStore, now } = deps;
  app.get(mintPath, { onRequest: noStore }, async () =>
    connect
      ? { enabled: true, cancelUrl: new URL(connect.callbackUrl).origin + "/" }
      : { enabled: false },
  );
  if (!connect) {
    for (const path of [mintPath, redeemPath])
      app.post(
        path,
        {
          onRequest: [
            noStore,
            async (_request, reply) =>
              reply.code(404).send({ error: "not_found" }),
          ],
        },
        async () => {},
      );
    return;
  }

  const perMinute = (max: number) =>
    new AddressLimit({ max, timeWindow: 60_000 }, now);
  const accounts = perMinute(10);
  const failures = perMinute(20);
  const authenticated = perMinute(connect.redeemPerMinute ?? 10_000);
  const expected = hash(connect.bearer);

  app.post<{ Body: { state?: unknown } }>(
    mintPath,
    { onRequest: [noStore, requireWebOrigin(deps.webOrigin)] },
    async (request, reply) => {
      const session = await deps.currentSession(request);
      if (!session)
        return reply
          .code(401)
          .send({ error: "signed_out", message: "Sign in to continue." });
      const voterId = session.voter.id;
      // A different tab may have switched accounts since the confirmation appeared.
      const expectedAccount = request.headers["x-pulse-account"];
      if (expectedAccount !== undefined && expectedAccount !== voterId)
        return reply.code(409).send({
          error: "account_changed",
          message: "Your account changed. Check it and try again.",
        });
      const limit = accounts.take(voterId);
      if (!limit.allowed) return limited(reply, limit.retryAfterSeconds);
      const state = request.body?.state;
      if (!validState(state))
        return reply.code(400).send({
          error: "bad_request",
          message: "Start again from Poll Agent.",
        });
      const code = randomBytes(32).toString("base64url");
      const createdAt = now();
      await connect.store.mint({
        codeHash: hash(code),
        app: client,
        stateHash: hash(state),
        voterId,
        generation: session.claims.generation,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 60_000),
      });
      return { url: connect.callbackUrl + "?code=" + code + "&state=" + state };
    },
  );

  async function authorize(request: FastifyRequest, reply: FastifyReply) {
    const bearer =
      /^Bearer (.+)$/i.exec(request.headers.authorization ?? "")?.[1] ?? "";
    if (!timingSafeEqual(hash(bearer), expected)) {
      const limit = failures.take(request.ip);
      if (!limit.allowed) return limited(reply, limit.retryAfterSeconds);
      return reply.code(401).send({ error: "unauthorized" });
    }
    const limit = authenticated.take(client);
    if (!limit.allowed) return limited(reply, limit.retryAfterSeconds);
  }

  app.post<{ Body: { code?: unknown; state?: unknown } }>(
    redeemPath,
    { onRequest: [noStore, authorize] },
    async (request, reply) => {
      const { code, state } = request.body ?? {};
      const invalid = () => reply.code(400).send({ error: "invalid_code" });
      if (
        typeof code !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(code) ||
        !validState(state)
      )
        return invalid();
      const grant = await connect.store.consume(
        { codeHash: hash(code), app: client, stateHash: hash(state) },
        now(),
      );
      if (!grant) return invalid();
      const voter = await deps.voters.byId(grant.voterId);
      if (!voter || (voter.sessionGeneration ?? 0) !== grant.generation)
        return invalid();
      const accountRef = createHmac("sha256", connect.refSecret)
        .update("odc-connect:v1:" + client + ":" + grant.voterId)
        .digest("base64url");
      return { accountRef };
    },
  );
}
