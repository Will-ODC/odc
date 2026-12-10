import type { Pool, PoolClient } from "pg";
import { inTransaction } from "../db/transaction.js";
import type { AllowedDomain, AllowedDomainSource } from "./allowlist.js";
import {
  assuranceOfAll,
  parseAssurance,
  parseCredentialKind,
  type CredentialKind,
} from "./assurance.js";
import { comparableAddress, type EmailAddress } from "./email.js";
import {
  PASSWORD_DAY_LIMIT,
  PASSWORD_DAY_MS,
  PASSWORD_WINDOW_LIMIT,
  PASSWORD_WINDOW_MS,
  assertPasswordHasEmail,
  checkedSessionGeneration,
  claimCap,
  RESERVED_SIGNUP_HASH,
  signupEmailAddresses,
  signupOwner,
  type SignupConfirmation,
  credentialLookupValue,
  passwordThrottleKey,
  type ClaimCap,
  type PasswordAttempt,
  type PasswordReservation,
  type PasswordThrottleStore,
  type PasswordWrite,
  type VoterPassword,
  type VoterPasswordSnapshot,
  CredentialNotHeldError,
  CredentialTakenError,
  LastCredentialError,
  emailOfAll,
  firstCredentials,
  voterWith,
  type ClaimStore,
  type Credential,
  type NewVoter,
  type PendingClaim,
  type Voter,
  type VoterStore,
} from "./store.js";

/**
 * Identity on Postgres: voters, the credentials they hold, outstanding sign-in
 * links, and the domains that name a community. Held to the same conformance
 * suites as the in-memory stores (`test/conformance/voter-store.ts`,
 * `claim-store.ts`).
 *
 * Every timestamp is one the caller passed in; nothing here asks the database
 * for the time (ADR-0021).
 */

/** The columns `voter` itself holds. Its address lives in `voter_credential`. */
const VOTER_ROW_COLUMNS =
  "id, community, assurance, claimed_at, proof_emails_opt_in," +
  " sessions_valid_from, session_generation";

/**
 * A voter's address, read from their `email` credential. With several, the
 * first proved is the one shown (ties in byte order, as `emailOfAll` breaks
 * them), so the answer never depends on the order rows happen to come back
 * in. Null for a voter with none.
 */
const EMAIL_OF_VOTER =
  "(select c.value from voter_credential c" +
  " where c.voter_id = voter.id and c.kind = 'email'" +
  ' order by c.verified_at, c.value collate "C" limit 1) as email';

const VOTER_COLUMNS = `${VOTER_ROW_COLUMNS}, ${EMAIL_OF_VOTER}`;

export class PostgresVoterStore implements VoterStore {
  constructor(
    private readonly pool: Pool,
    private readonly client?: PoolClient,
  ) {}

  get #db(): Pool | PoolClient {
    return this.client ?? this.pool;
  }

  #write<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.client ? work(this.client) : inTransaction(this.pool, work);
  }

  async byCredential(
    kind: CredentialKind,
    value: string,
  ): Promise<Voter | undefined> {
    return this.#one(
      `select ${VOTER_COLUMNS} from voter` +
        " join voter_credential held on held.voter_id = voter.id" +
        " where held.kind = $1 and held.value = $2",
      [kind, credentialLookupValue(kind, value)],
    );
  }

  async byId(id: string): Promise<Voter | undefined> {
    return this.#one(`select ${VOTER_COLUMNS} from voter where id = $1`, [id]);
  }

  async credentials(voterId: string): Promise<readonly Credential[]> {
    return heldBy(this.#db, voterId);
  }

  async create(
    voter: NewVoter,
    credentials: Credential | readonly Credential[],
    password?: VoterPassword,
  ): Promise<Voter> {
    const list = firstCredentials(credentials);
    assertPasswordHasEmail(password, list);
    // The stated level is not stored: it comes from the credentials.
    const assurance = assuranceOfAll(list.map((c) => c.kind));
    try {
      // One transaction: a voter whose credentials are refused is never left
      // behind as a voter with none or with some of them. Nothing creates a
      // voter with none on purpose yet (ADR-0033), so one appearing here
      // would be this method's fault.
      await this.#write(async (client) => {
        await registerCommunity(client, voter.community);
        await client.query(
          `insert into voter (${VOTER_ROW_COLUMNS})` +
            " values ($1, $2, $3, $4, $5, $6, $7)",
          [
            voter.id,
            voter.community,
            assurance,
            voter.claimedAt,
            voter.proofEmailsOptIn,
            voter.sessionsValidFrom ?? null,
            voter.sessionGeneration ?? 0,
          ],
        );
        for (const credential of list)
          await insertCredential(client, voter.id, credential);
        if (password) await writePassword(client, voter.id, password);
      });
    } catch (error) {
      // "This person already has a voter" is decided by the credentials,
      // whichever key the database happened to check first — the voter row is
      // written first, so a repeat of both id and credential reports the id.
      // A clash on the id alone is a different fault and is not dressed up as
      // that. Two creates racing for one credential: the loser waits on the
      // winner's uncommitted key and fails on it once the winner commits, so
      // by the time this reads, the winner's credential is there to find.
      if (!this.client && isUniqueViolation(error)) {
        for (const credential of list) {
          if (await this.byCredential(credential.kind, credential.value))
            throw new CredentialTakenError(credential.kind);
        }
      }
      throw error;
    }
    return voterWith({ ...voter, assurance }, emailOfAll(list));
  }

  async attach(
    voterId: string,
    credential: Credential,
  ): Promise<Voter | undefined> {
    parseCredentialKind(credential.kind);
    return this.#write(async (client) => {
      // The voter's row lock serializes every attach and detach for this
      // voter, so the level written below is computed from what it holds.
      if (!(await lockVoter(client, voterId))) return undefined;
      // `do nothing` rather than catching the violation: a caught error would
      // leave the transaction aborted. A competing attach of the same pair
      // holds its key uncommitted; this insert waits on it, and once that one
      // commits, finds the conflict and inserts nothing.
      const inserted = await insertCredential(
        client,
        voterId,
        credential,
        " on conflict (kind, value) do nothing",
      );
      if (!inserted) {
        const { rows } = await client.query<{ voter_id: string }>(
          "select voter_id from voter_credential where kind = $1 and value = $2",
          [credential.kind, credential.value],
        );
        const holder = rows[0]?.voter_id;
        // Held by this voter already: nothing to change (idempotent).
        if (holder === voterId) return readVoter(client, voterId);
        if (holder !== undefined)
          throw new CredentialTakenError(credential.kind);
        // The conflicting row was removed between the insert and the read.
        throw new Error("the credential changed while it was being attached");
      }
      return recompute(client, voterId);
    });
  }

  async detach(
    voterId: string,
    kind: CredentialKind,
    value: string,
  ): Promise<Voter | undefined> {
    return this.#write(async (client) => {
      // Locked first, so two detaches of a voter's last two credentials run
      // one after the other and the second sees only one left.
      if (!(await lockVoter(client, voterId))) return undefined;
      // Normalised as `byCredential` is, so any spelling it finds detaches.
      const stored = credentialLookupValue(kind, value);
      const held = await heldBy(client, voterId);
      if (!held.some((c) => c.kind === kind && c.value === stored))
        throw new CredentialNotHeldError(kind);
      if (held.length <= 1) throw new LastCredentialError(kind);
      await client.query(
        "delete from voter_credential" +
          " where kind = $1 and value = $2 and voter_id = $3",
        [kind, stored, voterId],
      );
      if (
        kind === "email" &&
        held.filter((c) => c.kind === "email").length === 1
      ) {
        await client.query("delete from voter_password where voter_id = $1", [
          voterId,
        ]);
      }
      return recompute(client, voterId);
    });
  }

  async getPassword(voterId: string): Promise<VoterPassword | undefined> {
    const { rows } = await this.#db.query<VoterPassword>(
      'select hash, set_at as "setAt" from voter_password where voter_id = $1',
      [voterId],
    );
    return rows[0];
  }

  async getPasswordWithGeneration(
    voterId: string | null,
  ): Promise<VoterPasswordSnapshot | undefined> {
    const { rows } = await this.#db.query<
      VoterPassword & { session_generation: string }
    >(
      `select password.hash, password.set_at as "setAt", voter.session_generation
       from voter_password as password join voter on voter.id = password.voter_id
       where password.voter_id = $1`,
      [voterId],
    );
    const row = rows[0];
    if (!row) return undefined;
    const { session_generation, ...password } = row;
    return {
      ...password,
      sessionGeneration: parseSessionGeneration(session_generation),
    };
  }

  async upsertPassword(
    voterId: string,
    password: VoterPassword,
  ): Promise<number | undefined> {
    return this.#write(async (client) => {
      // Serialize with detach so a racing write cannot restore an orphan password.
      if (!(await lockVoter(client, voterId))) return undefined;
      const { rowCount } = await client.query(
        "select 1 from voter_credential where voter_id = $1 and kind = 'email' limit 1",
        [voterId],
      );
      if (rowCount === 0) return undefined;
      await writePassword(client, voterId, password);
      const { rows } = await client.query<{ session_generation: string }>(
        "update voter set session_generation = session_generation + 1 where id = $1" +
          " returning session_generation",
        [voterId],
      );
      return parseSessionGeneration(rows[0]!.session_generation);
    });
  }

  async deletePassword(voterId: string): Promise<void> {
    await this.#db.query("delete from voter_password where voter_id = $1", [
      voterId,
    ]);
  }

  async replacePassword(
    voterId: string,
    password: VoterPassword,
    expectedGeneration: number,
  ): Promise<PasswordWrite> {
    return this.#write(async (client) => {
      // The voter's row lock serializes this with attach, detach, sign-out
      // and other password writes, so the generation read is the one advanced.
      if ((await lockedGeneration(client, voterId)) !== expectedGeneration)
        return { status: "signed_out" };
      const noticeAddresses = signupEmailAddresses(
        await heldBy(client, voterId),
      );
      if (noticeAddresses.length === 0) return { status: "email_required" };
      const { rowCount: held } = await client.query(
        "select 1 from voter_password where voter_id = $1",
        [voterId],
      );
      await writePassword(client, voterId, password);
      return {
        status: held === 0 ? "set" : "changed",
        generation: await advanceGeneration(client, voterId),
        noticeAddresses,
      };
    });
  }

  async removePassword(
    voterId: string,
    expectedGeneration: number,
  ): Promise<PasswordWrite> {
    return this.#write(async (client) => {
      if ((await lockedGeneration(client, voterId)) !== expectedGeneration)
        return { status: "signed_out" };
      const { rowCount } = await client.query(
        "delete from voter_password where voter_id = $1",
        [voterId],
      );
      if (rowCount === 0) return { status: "unchanged" };
      return {
        status: "removed",
        generation: await advanceGeneration(client, voterId),
        noticeAddresses: signupEmailAddresses(await heldBy(client, voterId)),
      };
    });
  }

  async rehashPassword(
    voterId: string,
    verifiedHash: string,
    newHash: string,
  ): Promise<boolean> {
    const { rowCount } = await this.#db.query(
      "update voter_password set hash = $3 where voter_id = $1 and hash = $2",
      [voterId, verifiedHash, newHash],
    );
    return rowCount === 1;
  }

  async setProofEmails(id: string, optIn: boolean): Promise<Voter | undefined> {
    return this.#one(
      "update voter set proof_emails_opt_in = $2 where id = $1" +
        ` returning ${VOTER_COLUMNS}`,
      [id, optIn],
    );
  }

  async advanceSessionGeneration(id: string): Promise<Voter | undefined> {
    return this.#one(
      "update voter set session_generation = session_generation + 1 where id = $1" +
        ` returning ${VOTER_COLUMNS}`,
      [id],
    );
  }

  async #one(sql: string, values: unknown[]): Promise<Voter | undefined> {
    const { rows } = await this.#db.query<VoterRow>(sql, values);
    const row = rows[0];
    return row ? toVoter(row) : undefined;
  }
}

async function writePassword(
  client: PoolClient,
  voterId: string,
  password: VoterPassword,
) {
  await client.query(
    `insert into voter_password (voter_id, hash, set_at) values ($1, $2, $3)
     on conflict (voter_id) do update set hash = excluded.hash, set_at = excluded.set_at`,
    [voterId, password.hash, password.setAt],
  );
}

const CLAIM_COLUMNS =
  "token_hash, kind, subject, community, proof_emails_opt_in, created_at," +
  " expires_at, used_at, pending_password_hash, pending_password_binding";

const LIVE_CLAIMS =
  "kind = $1 and subject = $2 and used_at is null and expires_at > $3" +
  " and (pending_password_hash is not null) = $4";

// A null hash is an ordinary link. An empty hash counts toward the signup
// cap but is hidden from both redemption and inspection until finalized.
const READY_CLAIM = "pending_password_hash is distinct from ''";

export class PostgresClaimStore implements ClaimStore {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  reserveSignup(
    claim: PendingClaim,
    binding: string,
    maxLive: number,
  ): Promise<boolean> {
    return this.putIfBelowCap(
      {
        ...claim,
        pendingPassword: { hash: RESERVED_SIGNUP_HASH, binding },
      },
      maxLive,
    );
  }

  async commitSignupHash(
    tokenHash: string,
    hash: string,
    now: Date,
  ): Promise<boolean> {
    if (hash === RESERVED_SIGNUP_HASH) throw new Error("empty signup hash");
    const { rowCount } = await this.#pool.query(
      "update pending_claim set pending_password_hash = $2" +
        " where token_hash = $1 and pending_password_hash = ''" +
        " and used_at is null and expires_at > $3",
      [tokenHash, hash, now],
    );
    return rowCount === 1;
  }

  async confirmSignup(
    claim: PendingClaim,
    account: NewVoter,
    password: VoterPassword,
    ownerEmail?: string,
  ): Promise<SignupConfirmation | undefined> {
    const confirm = () =>
      inTransaction<SignupConfirmation | undefined>(
        this.#pool,
        async (client) => {
          if (
            !(await spendClaim(
              client,
              claim.tokenHash,
              account.claimedAt,
              "signup",
            ))
          )
            return undefined;

          const voters = new PostgresVoterStore(this.#pool, client);
          const existing = await voters.byCredential(claim.kind, claim.subject);
          if (!existing) {
            const owner = signupOwner([claim.subject], ownerEmail);
            const voter = await voters.create(
              account,
              {
                kind: claim.kind,
                value: claim.subject,
                verifiedAt: account.claimedAt,
              },
              owner ? undefined : password,
            );
            return {
              voter,
              firstTime: true,
              password: owner ? "owner" : "saved",
              noticeAddresses: [],
            };
          }

          // The same lock as attach/detach and password changes. Read the current
          // holder and its addresses after locking, including for the owner check.
          await lockVoter(client, existing.id);
          const holder = await voters.byCredential(claim.kind, claim.subject);
          if (holder?.id !== existing.id)
            throw new Error("signup credential changed during confirmation");
          const addresses = signupEmailAddresses(
            await voters.credentials(holder.id),
          );
          const owner = signupOwner(addresses, ownerEmail);
          const voter =
            claim.proofEmailsOptIn && !holder.proofEmailsOptIn
              ? (await voters.setProofEmails(holder.id, true))!
              : holder;
          if (owner)
            return {
              voter,
              firstTime: false,
              password: "owner",
              noticeAddresses: [],
            };

          const held = await client.query(
            "select 1 from voter_password where voter_id = $1",
            [voter.id],
          );
          const generation = await voters.upsertPassword(voter.id, password);
          if (generation === undefined)
            throw new Error("sign-up voter lost its email credential");
          return {
            voter: { ...voter, sessionGeneration: generation },
            firstTime: false,
            password: "saved",
            noticeAddresses: addresses,
            passwordChange: held.rowCount === 0 ? "set" : "changed",
          };
        },
      );

    try {
      return await confirm();
    } catch (error) {
      // An ordinary link or another signup may have created the account
      // first. The failed transaction restored the claim, so retry against
      // the winning credential without keeping any writes from the loser.
      if (
        !isUniqueViolation(error) ||
        error.constraint !== "voter_credential_pkey"
      )
        throw error;
      return confirm();
    }
  }

  async putIfBelowCap(claim: PendingClaim, maxLive: number): Promise<boolean> {
    const subject =
      claim.kind === "email" ? comparableAddress(claim.subject) : claim.subject;
    return inTransaction(this.#pool, async (client) => {
      const cap = claimCap(claim);
      // There may be no pending row yet to lock. Serialize capped writes for
      // this subject and cap before counting, including across processes.
      await client.query(
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        [JSON.stringify(["pending_claim", claim.kind, subject, cap])],
      );
      const { rows } = await client.query<{ count: number }>(
        `select count(*)::int as count from pending_claim where ${LIVE_CLAIMS}`,
        [claim.kind, subject, claim.createdAt, cap === "signup"],
      );
      if ((rows[0]?.count ?? 0) >= maxLive) return false;
      // No server-clock dependency: this write supplies the same clock used
      // to decide whether a sign-in link is live.
      await client.query("delete from pending_claim where expires_at <= $1", [
        claim.createdAt,
      ]);
      await registerCommunity(client, claim.community);
      await client.query(
        `insert into pending_claim (${CLAIM_COLUMNS})` +
          " values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        [
          claim.tokenHash,
          claim.kind,
          subject,
          claim.community,
          claim.proofEmailsOptIn,
          claim.createdAt,
          claim.expiresAt,
          claim.usedAt ?? null,
          claim.pendingPassword?.hash ?? null,
          claim.pendingPassword?.binding ?? null,
        ],
      );
      return true;
    });
  }

  async byTokenHash(tokenHash: string): Promise<PendingClaim | undefined> {
    const { rows } = await this.#pool.query<ClaimRow>(
      `select ${CLAIM_COLUMNS} from pending_claim where token_hash = $1 and ${READY_CLAIM}`,
      [tokenHash],
    );
    const row = rows[0];
    return row ? toClaim(row) : undefined;
  }

  async wasUsed(tokenHash: string): Promise<boolean> {
    const { rowCount } = await this.#pool.query(
      "select 1 from used_claim where token_hash = $1",
      [tokenHash],
    );
    return rowCount === 1;
  }

  async markUsed(tokenHash: string, usedAt: Date): Promise<boolean> {
    return spendClaim(this.#pool, tokenHash, usedAt);
  }

  async discard(tokenHash: string): Promise<void> {
    // `used_at is null` in the statement, not checked first: a click that
    // spends the link between a read and a delete must win.
    await this.#pool.query(
      "delete from pending_claim where token_hash = $1 and used_at is null",
      [tokenHash],
    );
  }

  async purgeExpired(now: Date, usedBefore: Date): Promise<void> {
    await inTransaction(this.#pool, async (client) => {
      await client.query("delete from pending_claim where expires_at <= $1", [
        now,
      ]);
      // Migration 012 cannot know when pre-existing hash-only rows were used.
      // Date them from this application clock before deleting old markers, so
      // an upgrade retains every one for a complete safe window.
      await client.query(
        "update used_claim set used_at = $1 where used_at is null",
        [now],
      );
      await client.query("delete from used_claim where used_at <= $1", [
        usedBefore,
      ]);
    });
  }

  async liveFor(
    kind: CredentialKind,
    subject: string,
    now: Date,
    cap: ClaimCap = "link",
  ): Promise<readonly PendingClaim[]> {
    // `expires_at > now`: a link expiring exactly now is expired, as
    // ClaimService reads it (`expiresAt <= now` refuses).
    const { rows } = await this.#pool.query<ClaimRow>(
      `select ${CLAIM_COLUMNS} from pending_claim where ${LIVE_CLAIMS} and ${READY_CLAIM} order by created_at`,
      [
        kind,
        kind === "email" ? comparableAddress(subject) : subject,
        now,
        cap === "signup",
      ],
    );
    return rows.map(toClaim);
  }
}

async function spendClaim(
  db: Pool | PoolClient,
  tokenHash: string,
  usedAt: Date,
  mode: "any" | "signup" = "any",
): Promise<boolean> {
  // Delete and leave a hash-only replay marker in one statement. Row locks
  // serialize competing redeems and the expiry sweep; a deleted link cannot
  // be spent from a snapshot the service read before the sweep.
  const eligible =
    mode === "signup"
      ? `pending_password_hash is not null and ${READY_CLAIM}`
      : READY_CLAIM;
  const { rowCount } = await db.query(
    "with spent as (" +
      "delete from pending_claim" +
      ` where token_hash = $1 and used_at is null and expires_at > $2 and ${eligible}` +
      " returning token_hash)" +
      " insert into used_claim (token_hash, used_at)" +
      " select token_hash, $2 from spent",
    [tokenHash, usedAt],
  );
  return rowCount === 1;
}

export class PostgresPasswordThrottleStore implements PasswordThrottleStore {
  readonly #pool: Pool;
  readonly #key: ReturnType<typeof passwordThrottleKey>;
  readonly #refundable = new WeakMap<PasswordReservation, string>();

  constructor(pool: Pool, sessionSecret: string) {
    this.#pool = pool;
    this.#key = passwordThrottleKey(sessionSecret);
  }

  async recordAttempt(
    address: EmailAddress,
    now: Date,
  ): Promise<PasswordAttempt> {
    const key = this.#key(address);
    return inTransaction(this.#pool, async (client) => {
      // The conflict update reads the latest locked row and reserves the
      // attempt before the caller hashes. The fifth and twentieth attempts
      // themselves are admitted. Only subsequent attempts see the pause.
      const result = await client.query<PasswordReservation>(
        `insert into password_throttle as throttle
           (address_key, row_id, attempts, window_started_at, day_attempts, day_started_at)
         values ($1, gen_random_uuid(), 1, $2, 1, $2)
         on conflict (address_key) do update set
           (attempts, window_started_at, day_attempts, day_started_at, blocked_until) = (
             select attempts, window_start, day_attempts, day_start,
               case when attempts >= $5 then $2::timestamptz + $8::int * interval '1 millisecond' end
             from (
               select
                 case when throttle.window_started_at <= $3 then 1 else throttle.attempts + 1 end as attempts,
                 case when throttle.window_started_at <= $3 then $2 else throttle.window_started_at end as window_start,
                 case when throttle.day_started_at <= $4 then 1 else throttle.day_attempts + 1 end as day_attempts,
                 case when throttle.day_started_at <= $4 then $2 else throttle.day_started_at end as day_start
             ) as counts
           )
         where (throttle.blocked_until is null or throttle.blocked_until <= $2)
           and (throttle.day_attempts < $6
             or throttle.day_started_at + $7::int * interval '1 millisecond' <= $2)
         returning row_id as "rowId", window_started_at as "windowStartedAt",
           day_started_at as "dayStartedAt"`,
        [
          key,
          now,
          new Date(now.getTime() - PASSWORD_WINDOW_MS),
          new Date(now.getTime() - PASSWORD_DAY_MS),
          PASSWORD_WINDOW_LIMIT,
          PASSWORD_DAY_LIMIT,
          PASSWORD_DAY_MS,
          PASSWORD_WINDOW_MS,
        ],
      );
      await sweepThrottle(client, now);
      const reservation = result.rows[0];
      if (reservation) {
        this.#refundable.set(reservation, key);
        return { allowed: true, reservation };
      }
      // ON CONFLICT holds the row lock even when its WHERE skips the update.
      const { rows } = await client.query<{ blocked_until: Date }>(
        `select greatest(blocked_until,
           case when day_attempts >= $2 then day_started_at + $3::int * interval '1 millisecond' end
         ) as blocked_until from password_throttle where address_key = $1`,
        [key, PASSWORD_DAY_LIMIT, PASSWORD_DAY_MS],
      );
      return { allowed: false, blockedUntil: rows[0]!.blocked_until };
    });
  }

  async refund(
    address: EmailAddress,
    reservation: PasswordReservation,
  ): Promise<void> {
    const key = this.#key(address);
    if (this.#refundable.get(reservation) !== key) return;
    // Consume the reservation before yielding so concurrent refunds cannot reuse it.
    // If the UPDATE below fails the refund is lost: stricter limits, on purpose.
    this.#refundable.delete(reservation);
    // The daily deadline is derived from day_attempts. blocked_until stores
    // the short pause so it can survive a refund against only the daily count.
    await this.#pool.query(
      `update password_throttle set
         day_attempts = greatest(0, day_attempts - (day_started_at = $3)::int),
         attempts = greatest(0, attempts - (window_started_at = $4)::int),
         blocked_until = case when window_started_at = $4 and attempts <= $5
           then null else blocked_until end
       where address_key = $1 and row_id = $2`,
      [
        key,
        reservation.rowId,
        reservation.dayStartedAt,
        reservation.windowStartedAt,
        PASSWORD_WINDOW_LIMIT,
      ],
    );
  }

  async clearOnSuccess(address: EmailAddress, now: Date): Promise<void> {
    const key = this.#key(address);
    await inTransaction(this.#pool, async (client) => {
      await client.query(
        "delete from password_throttle where address_key = $1",
        [key],
      );
      await sweepThrottle(client, now);
    });
  }
}

async function sweepThrottle(client: PoolClient, now: Date): Promise<void> {
  // The short window can cross the day boundary. Skip busy rows so a sweep
  // cannot make concurrent attempts for different addresses deadlock.
  await client.query(
    `delete from password_throttle where address_key in (
       select address_key from password_throttle
       where day_started_at < $1 and window_started_at <= $2
         and (blocked_until is null or blocked_until <= $3)
       for update skip locked
     )`,
    [
      new Date(now.getTime() - PASSWORD_DAY_MS),
      new Date(now.getTime() - PASSWORD_WINDOW_MS),
      now,
    ],
  );
}

/**
 * The allowlist, as the rows `CLAUDE.md` promises it is: adding a community's
 * domain is an insert (`allowDomain`), never a deploy.
 */
export class PostgresDomainSource implements AllowedDomainSource {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async rows(): Promise<readonly AllowedDomain[]> {
    // Normalised on the way out, as StaticDomainSource normalises on the way
    // in: the allowlist is managed by inserts, and a row typed by hand as
    // 'Student.UBC.ca' must still match ada@student.ubc.ca. Tabs and line
    // breaks are stripped too, as JavaScript's trim() strips them; SQL's
    // trim() alone takes only spaces. The order only makes the list read the
    // same each time; nothing depends on it.
    const { rows } = await this.#pool.query<{
      community: string;
      domain: string;
      include_subdomains: boolean;
    }>(
      "select community, lower(btrim(domain, E' \\t\\r\\n')) as domain," +
        " include_subdomains from allowed_domain order by community, domain",
    );
    return rows.map((row) => ({
      community: row.community,
      domain: row.domain,
      includeSubdomains: row.include_subdomains,
    }));
  }
}

/**
 * Let a domain name a community: addresses at it sign in as members of it
 * (ADR-0030 — every other address still signs in, with no community). Normalised as
 * `StaticDomainSource` normalises — trimmed and lowercase — and idempotent on
 * the `(community, domain)` key, so a seed can run it on every boot.
 */
export async function allowDomain(
  pool: Pool,
  row: AllowedDomain,
): Promise<void> {
  await inTransaction(pool, async (client) => {
    await registerCommunity(client, row.community);
    await client.query(
      "insert into allowed_domain (community, domain, include_subdomains)" +
        " values ($1, $2, $3)" +
        " on conflict (community, domain)" +
        " do update set include_subdomains = excluded.include_subdomains",
      [
        row.community,
        row.domain.trim().toLowerCase(),
        row.includeSubdomains === true,
      ],
    );
  });
}

/** Lock the voter's row and read its generation; undefined for no voter. */
async function lockedGeneration(
  client: PoolClient,
  voterId: string,
): Promise<number | undefined> {
  const { rows } = await client.query<{ session_generation: string }>(
    "select session_generation from voter where id = $1 for update",
    [voterId],
  );
  const row = rows[0];
  return row && parseSessionGeneration(row.session_generation);
}

/** Advance a locked voter's generation and return the new one. */
async function advanceGeneration(
  client: PoolClient,
  voterId: string,
): Promise<number> {
  const { rows } = await client.query<{ session_generation: string }>(
    "update voter set session_generation = session_generation + 1 where id = $1" +
      " returning session_generation",
    [voterId],
  );
  return parseSessionGeneration(rows[0]!.session_generation);
}

/** Lock a voter's row for the rest of the transaction; false if there is none. */
async function lockVoter(
  client: PoolClient,
  voterId: string,
): Promise<boolean> {
  const { rowCount } = await client.query(
    "select 1 from voter where id = $1 for update",
    [voterId],
  );
  return rowCount === 1;
}

/** Write one credential for a voter; false if `onConflict` skipped it. */
async function insertCredential(
  client: PoolClient,
  voterId: string,
  credential: Credential,
  onConflict = "",
): Promise<boolean> {
  const { rowCount } = await client.query(
    "insert into voter_credential" +
      " (kind, value, voter_id, params, verified_at)" +
      ` values ($1, $2, $3, $4, $5)${onConflict}`,
    [
      credential.kind,
      credential.value,
      voterId,
      JSON.stringify(credential.params ?? {}),
      credential.verifiedAt,
    ],
  );
  return rowCount === 1;
}

/**
 * A voter's credentials in `VoterStore.credentials` order. `collate "C"` is
 * byte order, the order the in-memory store breaks ties in.
 */
async function heldBy(
  db: Pool | PoolClient,
  voterId: string,
): Promise<readonly Credential[]> {
  const { rows } = await db.query<{
    kind: string;
    value: string;
    params: Record<string, unknown>;
    verified_at: Date;
  }>(
    "select kind, value, params, verified_at from voter_credential" +
      " where voter_id = $1" +
      ' order by verified_at, kind collate "C", value collate "C"',
    [voterId],
  );
  return rows.map((row) => ({
    kind: parseCredentialKind(row.kind),
    value: row.value,
    verifiedAt: row.verified_at,
    params: row.params,
  }));
}

/**
 * Write the voter's level as the highest its credentials confer (ADR-0051
 * decision 4), in the caller's transaction, and read the voter back.
 */
async function recompute(
  client: PoolClient,
  voterId: string,
): Promise<Voter | undefined> {
  const held = await heldBy(client, voterId);
  const { rows } = await client.query<VoterRow>(
    `update voter set assurance = $2 where id = $1 returning ${VOTER_COLUMNS}`,
    [voterId, assuranceOfAll(held.map((c) => c.kind))],
  );
  return rows[0] ? toVoter(rows[0]) : undefined;
}

async function readVoter(
  client: PoolClient,
  voterId: string,
): Promise<Voter | undefined> {
  const { rows } = await client.query<VoterRow>(
    `select ${VOTER_COLUMNS} from voter where id = $1`,
    [voterId],
  );
  return rows[0] ? toVoter(rows[0]) : undefined;
}

/** Register a legacy label with its write, preserving an existing display name. */
async function registerCommunity(
  client: PoolClient,
  community: string | null,
): Promise<void> {
  if (community === null) return;
  if (community === "pulse-general")
    throw new Error("General is a posting destination, not membership");
  await client.query(
    "insert into community (id, label) values ($1, $1) on conflict (id) do nothing",
    [community],
  );
}

interface VoterRow {
  id: string;
  email: string | null;
  community: string | null;
  assurance: string;
  claimed_at: Date;
  proof_emails_opt_in: boolean;
  sessions_valid_from: Date | null;
  session_generation: string;
}

interface ClaimRow {
  token_hash: string;
  kind: string;
  subject: string;
  community: string | null;
  proof_emails_opt_in: boolean;
  created_at: Date;
  expires_at: Date;
  used_at: Date | null;
  pending_password_hash: string | null;
  pending_password_binding: string | null;
}

// Optional fields are left out when the column is null, never set to
// undefined — the shape the in-memory stores hand back. `community` and
// `email` are not optional: they are always present, and null is their value
// for no community and no address.

function parseSessionGeneration(value: string): number {
  return checkedSessionGeneration(Number(value));
}

function toVoter(row: VoterRow): Voter {
  const generation = parseSessionGeneration(row.session_generation);
  const voter: Voter = {
    id: row.id,
    email: row.email,
    community: row.community,
    assurance: parseAssurance(row.assurance),
    claimedAt: row.claimed_at,
    proofEmailsOptIn: row.proof_emails_opt_in,
  };
  return {
    ...voter,
    ...(row.sessions_valid_from
      ? { sessionsValidFrom: row.sessions_valid_from }
      : {}),
    ...(generation ? { sessionGeneration: generation } : {}),
  };
}

function toClaim(row: ClaimRow): PendingClaim {
  const claim: PendingClaim = {
    tokenHash: row.token_hash,
    kind: linkKind(row.kind),
    subject: row.subject,
    community: row.community,
    proofEmailsOptIn: row.proof_emails_opt_in,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
  if (
    row.pending_password_hash !== null &&
    row.pending_password_binding !== null
  ) {
    claim.pendingPassword = {
      hash: row.pending_password_hash,
      binding: row.pending_password_binding,
    };
  }
  if (row.used_at !== null) claim.usedAt = row.used_at;
  return claim;
}

/**
 * A pending link proves only an address: a stored kind other than `email` is
 * refused, not guessed at. Provider credentials never pass through a link.
 */
function linkKind(word: string): CredentialKind {
  if (word !== "email") {
    throw new Error(`unknown credential kind: ${JSON.stringify(word)}`);
  }
  return word;
}

/** Postgres's code for a unique violation. */
const UNIQUE_VIOLATION = "23505";

function isUniqueViolation(
  error: unknown,
): error is { code: "23505"; constraint?: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}
