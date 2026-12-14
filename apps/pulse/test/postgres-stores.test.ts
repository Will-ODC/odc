import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Pool } from "pg";
import { PostgresCreationStore } from "../src/authoring/pg-store.js";
import { PostgresContributionsStore } from "../src/contributions/pg-store.js";
import { createPostgresStores } from "../src/db/postgres-stores.js";
import {
  PostgresClaimStore,
  PostgresDomainSource,
  PostgresPasswordThrottleStore,
  PostgresVoterStore,
} from "../src/identity/pg-store.js";
import { PENDING_TTL_MS } from "../src/images/limits.js";
import { PostgresImageStore } from "../src/images/pg-store.js";
import { PostgresMemberProfileStore } from "../src/profiles/pg-store.js";
import { PostgresVotingStore } from "../src/voting/pg-store.js";
import { PostgresSuggestionStore } from "../src/voting/pg-suggestions.js";

// No connection or query methods: assembling the adapters must do no I/O.
const unusedPool = {} as Pool;

test("assembles PostgreSQL adapters with one voter store to share", () => {
  const stores = createPostgresStores(unusedPool, { creation: {} });
  const { voters, creation } = stores;

  assert.ok(voters instanceof PostgresVoterStore);
  assert.deepEqual(
    Object.values(stores).filter(
      (store) => store instanceof PostgresVoterStore,
    ),
    [voters],
  );
  assert.equal(stores.voters, voters);
  assert.ok(stores.votes instanceof PostgresVotingStore);
  assert.ok(stores.suggestions instanceof PostgresSuggestionStore);
  assert.ok(stores.claims instanceof PostgresClaimStore);
  assert.ok(stores.domains instanceof PostgresDomainSource);
  assert.ok(creation instanceof PostgresCreationStore);
  assert.equal(stores.creation, creation);
  assert.ok(stores.images instanceof PostgresImageStore);
  assert.ok(stores.contributions instanceof PostgresContributionsStore);
  assert.ok(stores.profiles instanceof PostgresMemberProfileStore);
  assert.equal(stores.passwordThrottle, undefined);
});

test("creates the password throttle when given a session secret", () => {
  const stores = createPostgresStores(unusedPool, {
    creation: {},
    passwordThrottleSecret: "a-session-secret-long-enough-for-tests",
  });
  assert.ok(stores.passwordThrottle instanceof PostgresPasswordThrottleStore);
});

test("passes the owner option to the lazily created store", () => {
  const stores = createPostgresStores(unusedPool, {
    creation: { ownerEmail: "invalid" },
  });
  assert.throws(
    () => stores.creation,
    /PULSE_OWNER_EMAIL is not a usable address/,
  );
});

test("forwards clocks to the image and profile stores", async () => {
  const imageTime = new Date("2026-12-10T12:00:00Z");
  const profileTime = new Date("2026-12-12T12:00:00Z");
  const imageCutoffs: Date[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("select session_generation")) {
        return { rows: [{ session_generation: "0" }] };
      }
      if (sql.startsWith("insert into member_profile")) {
        const [, public_id, display_name, bio, visible, timestamp] = params;
        return {
          rows: [
            {
              public_id,
              display_name,
              bio,
              visible,
              created_at: timestamp,
              updated_at: timestamp,
            },
          ],
        };
      }
      return { command: sql.toUpperCase() };
    },
    release: () => undefined,
  });
  const pool = {
    connect: async () => client,
    query: async (_sql: string, [cutoff]: [Date]) => {
      imageCutoffs.push(cutoff);
      return { rowCount: 0 };
    },
  } as unknown as Pool;
  const stores = createPostgresStores(pool, {
    creation: {},
    images: { clock: () => imageTime },
    profiles: { clock: () => profileTime },
  });

  await stores.images.sweepPending();
  assert.deepEqual(
    imageCutoffs[0],
    new Date(imageTime.getTime() - PENDING_TTL_MS),
  );

  const profile = await stores.profiles.save(
    { voterId: "voter", sessionGeneration: 0 },
    { displayName: "Ada", bio: "", visible: true },
  );
  assert.deepEqual(profile.updatedAt, profileTime);
});
