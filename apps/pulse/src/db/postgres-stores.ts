import { PostgresConnectStore } from "../connect/pg-store.js";
import type { Pool } from "pg";
import { PostgresCreationStore } from "../authoring/pg-store.js";
import type { CreationOptions } from "../authoring/store.js";
import { PostgresContributionsStore } from "../contributions/pg-store.js";
import {
  PostgresClaimStore,
  PostgresDomainSource,
  PostgresPasswordThrottleStore,
  PostgresVoterStore,
} from "../identity/pg-store.js";
import { PostgresImageStore } from "../images/pg-store.js";
import type { ImageStoreOptions } from "../images/store.js";
import { PostgresMemberProfileStore } from "../profiles/pg-store.js";
import type { ProfileStoreOptions } from "../profiles/store.js";
import { PostgresVotingStore } from "../voting/pg-store.js";
import { PostgresSuggestionStore } from "../voting/pg-suggestions.js";

export interface PostgresStoreOptions {
  creation: CreationOptions;
  images?: ImageStoreOptions;
  profiles?: ProfileStoreOptions;
  /** Supply the session secret only when password sign-in is enabled. */
  passwordThrottleSecret?: string;
}

/** Assemble adapters for a pool managed by the caller. */
export function createPostgresStores(
  pool: Pool,
  options: PostgresStoreOptions,
) {
  const { passwordThrottleSecret } = options;
  let creation: PostgresCreationStore | undefined;
  return {
    connectCodes: new PostgresConnectStore(pool),
    voters: new PostgresVoterStore(pool),
    votes: new PostgresVotingStore(pool),
    suggestions: new PostgresSuggestionStore(pool),
    claims: new PostgresClaimStore(pool),
    domains: new PostgresDomainSource(pool),
    // Production runs its startup sweeps before validating creation options.
    get creation() {
      return (creation ??= new PostgresCreationStore(pool, options.creation));
    },
    images: new PostgresImageStore(pool, options.images),
    contributions: new PostgresContributionsStore(pool),
    profiles: new PostgresMemberProfileStore(pool, options.profiles),
    passwordThrottle:
      passwordThrottleSecret === undefined
        ? undefined
        : new PostgresPasswordThrottleStore(pool, passwordThrottleSecret),
  };
}
