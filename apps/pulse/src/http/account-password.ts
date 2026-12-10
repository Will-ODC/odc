import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preParsingHookHandler,
} from "fastify";
import type { ClaimService } from "../identity/claim.js";
import { parseEmail } from "../identity/email.js";
import {
  checkPassword,
  HashGateFullError,
  type PasswordHasher,
} from "../identity/password.js";
import {
  signupEmailAddresses,
  type PasswordWrite,
  type VoterStore,
} from "../identity/store.js";
import type { recentSignInGuard } from "./recent-sign-in.js";
import type { SessionClaims } from "./session.js";

type Hook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

export interface AccountPasswordDeps {
  voters: VoterStore;
  /** Sends the set, changed and removed notices. */
  claims: Pick<ClaimService, "notifyPasswordChange">;
  /**
   * Present only with `PULSE_PASSWORD_SIGN_IN=on`. Without it, setting a
   * password answers the ordinary 404 and removal stays served (ADR-0052
   * decision 13), so a password set while it was on can always be removed.
   */
  hasher: PasswordHasher | undefined;
  /** Whether this voter is the owner's account (ADR-0037, ADR-0052 decision 12). */
  isOwner: (voterId: string) => Promise<boolean>;
  requireRecentSignIn: ReturnType<typeof recentSignInGuard>;
  issueSession: (
    reply: FastifyReply,
    voterId: string,
    generation: number,
    preserved?: SessionClaims,
  ) => void;
  noStore: Hook;
  sameOrigin: Hook;
  requireJson: preParsingHookHandler;
  now: () => Date;
}

const REAUTH_MESSAGE = "Sign in again to set, change or remove your password.";

/**
 * Setting, changing and removing a password while signed in (ADR-0052
 * decision 7). Both routes need a session issued in the last ten minutes and
 * no current password. Each write advances the session generation in the same
 * transaction, so every other session ends; this session is re-issued under
 * the new generation keeping its original issue time and expiry, so a change
 * never freshens it. A notice goes to every address the account holds after
 * the change commits.
 *
 * Request bodies here are never logged; the log line is the outcome only.
 */
export function registerAccountPasswordRoutes(
  app: FastifyInstance,
  deps: AccountPasswordDeps,
): void {
  // ADR-0052 decision 9: ten per hour per client on each of these routes.
  const limit = () =>
    app.rateLimit({
      max: 10,
      timeWindow: "1 hour",
      onExceeded: (request) => request.log.info("refused:throttled"),
    });

  const finish = async (
    request: FastifyRequest,
    reply: FastifyReply,
    session: { voterId: string; claims: SessionClaims },
    write: PasswordWrite,
    addresses: readonly string[],
  ) => {
    switch (write.status) {
      case "signed_out":
        // A sign-out or another change committed first: this session is
        // already revoked, and nothing was written.
        request.log.info("refused:signed_out");
        return reply
          .code(401)
          .send({ error: "signed_out", message: "Sign in to do that." });
      case "email_required":
        return emailRequired(request, reply);
      case "unchanged":
        request.log.info("password:unchanged");
        return reply.send({ status: "removed" });
      case "set":
      case "changed":
      case "removed":
        deps.issueSession(
          reply,
          session.voterId,
          write.generation,
          session.claims,
        );
        await deps.claims.notifyPasswordChange(addresses, write.status);
        request.log.info(`password:${write.status}`);
        return reply.send({
          status: write.status === "removed" ? "removed" : "saved",
        });
    }
  };

  const { hasher } = deps;
  if (hasher) {
    app.post(
      "/api/me/password",
      {
        onRequest: [deps.noStore, limit(), deps.sameOrigin],
        preParsing: deps.requireJson,
      },
      async (request, reply) => {
        const session = await deps.requireRecentSignIn(
          request,
          reply,
          REAUTH_MESSAGE,
        );
        if (!session) return reply;
        const { voter, claims } = session;

        const password = (request.body as { password?: unknown } | null)
          ?.password;
        if (typeof password !== "string") {
          return reply.code(400).send({
            error: "bad_request",
            message: "That request could not be read.",
          });
        }
        if (await deps.isOwner(voter.id)) {
          request.log.info("refused:owner");
          return reply.code(403).send({
            error: "owner_no_password",
            message: "The owner account signs in with an emailed link.",
          });
        }
        const addresses = signupEmailAddresses(
          await deps.voters.credentials(voter.id),
        );
        if (addresses.length === 0) return emailRequired(request, reply);
        // Every address the account holds is a context word (decision 4).
        for (const address of addresses) {
          const check = checkPassword(password, {
            address: parseEmail(address),
          });
          if (!check.ok) {
            request.log.info("refused:rule");
            return reply
              .code(422)
              .send({ error: check.rule, message: check.message });
          }
        }

        let hash;
        try {
          hash = await hasher.hash(password);
        } catch (error) {
          if (!(error instanceof HashGateFullError)) throw error;
          request.log.info("refused:busy");
          return reply.code(503).send({
            error: "busy",
            message: "Too many people are signing in. Try again in a moment.",
          });
        }
        const write = await deps.voters.replacePassword(
          voter.id,
          { hash, setAt: deps.now() },
          claims.generation,
        );
        return finish(
          request,
          reply,
          { voterId: voter.id, claims },
          write,
          await noticeAddresses(deps.voters, voter.id, write),
        );
      },
    );
  } else {
    app.post(
      "/api/me/password",
      {
        onRequest: async (request, reply) => {
          await deps.noStore(request, reply);
          reply.callNotFound();
          return reply;
        },
      },
      async () => undefined,
    );
  }

  // No owner check, and served with the switch off (decisions 12 and 13).
  app.post(
    "/api/me/password/remove",
    { onRequest: [deps.noStore, limit(), deps.sameOrigin] },
    async (request, reply) => {
      const session = await deps.requireRecentSignIn(
        request,
        reply,
        REAUTH_MESSAGE,
      );
      if (!session) return reply;
      const { voter, claims } = session;
      const write = await deps.voters.removePassword(
        voter.id,
        claims.generation,
      );
      return finish(
        request,
        reply,
        { voterId: voter.id, claims },
        write,
        await noticeAddresses(deps.voters, voter.id, write),
      );
    },
  );
}

/** Every address the account holds once the change has committed. */
async function noticeAddresses(
  voters: VoterStore,
  voterId: string,
  write: PasswordWrite,
): Promise<readonly string[]> {
  if (
    write.status !== "set" &&
    write.status !== "changed" &&
    write.status !== "removed"
  )
    return [];
  return signupEmailAddresses(await voters.credentials(voterId));
}

function emailRequired(request: FastifyRequest, reply: FastifyReply) {
  request.log.info("refused:email_required");
  return reply.code(409).send({
    error: "email_required",
    message: "Add an email address first.",
  });
}
