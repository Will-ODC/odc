/**
 * What the client expects the pulse API to speak.
 *
 * Written from the UI's needs, deliberately ahead of the server in two places
 * the product has already decided on:
 *
 *  - `method` — a poll says how it is answered. `single` and `approval` today;
 *    `ranked` is the reason a ballot is an array rather than one number, so
 *    adding it later changes no shape here.
 *  - a vote can be **changed** until the poll closes. `castVote` is therefore
 *    idempotent-by-replacement, and `changed` is a normal outcome, not an error.
 */

export type PollMethod = "single" | "approval";
export type VotePrivacy = "anonymous" | "public";

export type PictureInput = { id: string; alt: string };
export type PictureChange = PictureInput | { expectedImageId: string };

export type PublicImage =
  | {
      kind: "upload" | "category";
      displayUrl: string;
      thumbUrl: string;
      width: number;
      height: number;
      alt: string;
    }
  | { kind: "tile" };

export interface Poll {
  /** Older API responses omit this field. */
  votePrivacy?: VotePrivacy;
  id: string;
  question: string;
  /** Plain text from the poster, or null when absent. */
  context?: string | null;
  /** Older poll responses may lack a picture. */
  image?: PublicImage;
  /** Ordered; a ballot references positions in this array, never the text. */
  choices: string[];
  method: PollMethod;
  /**
   * The poll each choice opens next, position for position with `choices`, and
   * `null` where that choice ends the run. Answering is also navigating.
   */
  next: (string | null)[];
  /** Whether people may add options of their own to this poll. */
  acceptsSuggestions: boolean;
  /** ISO timestamp, or null when the poll has no closing time. */
  closesAt: string | null;
  open: boolean;
  /**
   * Who posted it, as they chose to be shown (ADR-0037). Absent on polls
   * that predate posting: no author is invented for those.
   */
  attribution?: Attribution;
  /** Where it was posted. Absent on polls that predate posting. */
  community?: PostingCommunity;
}

/**
 * How a poster is shown to readers. Anonymous by default; a name is what the
 * poster typed for that one post, never proof of who they are.
 */
export type Attribution =
  { kind: "anonymous" } | { kind: "named"; name: string };

/** A posting destination. `pulse-general` is General, for anyone. */
export interface PostingCommunity {
  id: string;
  label: string;
}

/** `GET /api/poll-creation/context`: what the form needs to know first. */
export interface CreationContext {
  community: PostingCommunity;
  canPostUnlimited: boolean;
  purposeVersion: string;
  /** Whether this account has already made the purpose promise. */
  purposeAcknowledged: boolean;
}

/** `POST /api/polls`: one new question, exactly as the server takes it. */
export interface NewPollRequest {
  question: string;
  choices: string[];
  method: PollMethod;
  /** Left out for the server's seven-day default. */
  closesAt?: string;
  attribution: Attribution;
  /** Sent only on a first post, when the promise was just made. */
  purposeAcknowledgement?: string;
  /** A pending upload and its required description. */
  image?: PictureInput;
  /** ADR-0048: sent only as `"public"`; left out, the votes are anonymous. */
  votePrivacy?: VotePrivacy;
}

/**
 * An option someone added themselves.
 *
 * Not a choice on the ballot: choices are answered by position, so adding one
 * mid-poll would change what earlier ballots meant. Suggestions are counted on
 * their own, and nothing records who made one.
 */
export interface Suggestion {
  id: string;
  text: string;
  /** How many people have said something like it. */
  count: number;
}

/** A choice the poll already lists. Mirrors the server's `BallotChoice`. */
export interface BallotChoice {
  /** Position in `Poll.choices` — what a vote records. */
  index: number;
  label: string;
}

/**
 * What came of adding one. Near-duplicates are folded together and never
 * refused — `seconded` means someone had already said it and their wording
 * keeps the floor. `on_ballot` means the poll already offers it, so nothing
 * was added and the person is pointed at the choice they can vote for.
 * `related` is what came close without folding in, shown so a person can see
 * they are near an existing idea.
 */
export type SuggestResult =
  | {
      status: "added" | "seconded";
      suggestion: Suggestion;
      related: Suggestion[];
    }
  | { status: "on_ballot"; choice: BallotChoice; related: Suggestion[] };

/** One person's answer. Always an array — one entry for `single`. */
export type Ballot = number[];

export interface ChoiceResult {
  index: number;
  label: string;
  count: number;
  /** Percentage. For `approval` these do not sum to 100, and shouldn't. */
  share: number;
  /** How many of the people who confirmed by email picked this (ADR-0040). */
  confirmedCount: number;
  /** `confirmedCount / confirmedVoters`, as a percentage; 0 when nobody confirmed. */
  confirmedShare: number;
}

export interface Results {
  /** Older API responses omit this field. */
  votePrivacy?: VotePrivacy;
  pollId: string;
  question: string;
  method: PollMethod;
  choices: ChoiceResult[];
  /** Ballots cast. A ballot can contain several selections. */
  voters: number;
  /**
   * People who confirmed by email, counted once per person (ADR-0040). Always
   * present, `0` when nobody has, and never more than `voters`. An email
   * address is not a person: two addresses are two confirmed people.
   */
  confirmedVoters: number;
}

export interface PublicVote {
  name: string | null;
  choices: number[];
}

export interface PublicVotesPage {
  items: PublicVote[];
  nextCursor: string | null;
}

export type RemoveVoteOutcome =
  { status: "removed" | "none"; results: Results } | { status: "closed" };

export type CastOutcome =
  | { status: "counted"; ballot: Ballot; results: Results }
  | { status: "changed"; ballot: Ballot; results: Results }
  | { status: "closed" };

/**
 * The signed-in person, in the server's own field names (`GET /api/me` →
 * `{ voter: { id, email, community } }`). `id`, not `voterId`: one name for one
 * thing, so nothing has to be renamed on the way in or out.
 */
export interface Me {
  id: string;
  /** `null` when the address's domain matched no community (ADR-0030). */
  community: string | null;
  /** The address the link was sent to, shown back so a typo is obvious. */
  email: string;
}

/** The signed-in account and its password controls from GET /api/me. */
export interface AccountSession extends Me {
  hasPassword: boolean;
  owner: boolean;
}

export interface PollSummary {
  /** Older API responses omit this field. */
  votePrivacy?: VotePrivacy;
  id: string;
  question: string;
  /** Older listing responses omit context. */
  context?: string | null;
  method: PollMethod;
  createdAt: string;
  closesAt: string | null;
  open: boolean;
  /**
   * The row's picture (ADR-0049 section 4), for the list thumbnail (#427).
   * Older API responses omit it; the row then draws the letter tile.
   */
  image?: PublicImage;
}
export interface PollPage {
  polls: PollSummary[];
  nextCursor: string | null;
}

export interface MyVote {
  votePrivacy?: VotePrivacy;
  pollId: string;
  question: string;
  /** Labels of the chosen positions, in `ballot` order. */
  choices: string[];
  /** Chosen positions, ascending. */
  ballot: number[];
  castAt: string;
  closesAt: string | null;
  open: boolean;
}
export interface MyVotesPage {
  votes: MyVote[];
  nextCursor: string | null;
}

export interface PublicMemberProfile {
  publicId: string;
  displayName: string;
  bio: string;
  createdAt: string;
}

export interface MemberProfile extends PublicMemberProfile {
  visible: boolean;
  updatedAt: string;
}

export interface ProfileRequest {
  /** Account the editor loaded; the server refuses a different session owner. */
  ownerAccountId: string;
  displayName: string;
  bio: string;
  visible: boolean;
}

export type PollAgentInfo =
  { enabled: false } | { enabled: true; cancelUrl: string };

export interface PulseApi {
  pollAgentInfo(): Promise<PollAgentInfo>;
  connectPollAgent(state: string, accountId: string): Promise<string>;
  profile(publicId: string): Promise<PublicMemberProfile>;
  /** With `ownerAccountId`, the server refuses (409 account_changed) if another account is signed in. */
  myProfile(ownerAccountId?: string): Promise<MemberProfile | null>;
  saveProfile(request: ProfileRequest): Promise<MemberProfile>;
  listPolls(community: string, cursor?: string): Promise<PollPage>;
  myVotes(cursor?: string): Promise<MyVotesPage>;
  /**
   * Ask for a sign-in link. `proofEmailsOptIn` is the opt-in for hearing what
   * came of the vote — the server's own name for it, and a real boolean either
   * way, because it refuses anything else rather than reading it as false.
   */
  requestLink(
    email: string,
    proofEmailsOptIn: boolean,
    /**
     * The community the person picked, after a `choose_community` answer.
     * Left out otherwise — the server needs it only for an address that
     * belongs to several, and refuses one the address does not belong to.
     */
    community?: string,
    intent?: "reset",
  ): Promise<RequestLinkResult>;
  /**
   * Which address the emailed link signs in as. Spends nothing, so the screen
   * can ask the person before it signs them in (#681).
   */
  checkLink(token: string): Promise<string>;
  signInProviders(signal?: AbortSignal): Promise<{ password: boolean }>;
  signInWithPassword(email: string, password: string): Promise<void>;
  signUp(
    email: string,
    password: string,
    proofEmailsOptIn: boolean,
    community?: string,
  ): Promise<RequestLinkResult>;
  /** Redeem the token from the emailed link. Spends it and signs in. */
  redeem(token: string): Promise<RedeemedVoter>;
  me(): Promise<Me | null>;
  account(): Promise<AccountSession | null>;
  savePassword(password: string): Promise<void>;
  removePassword(): Promise<void>;
  /**
   * Sign out everywhere, not only in this browser: every session issued before
   * now stops working. Resolves once the server has done it.
   */
  signOut(): Promise<void>;
  poll(pollId: string, signal?: AbortSignal): Promise<Poll>;
  pollPictureAccess(pollId: string): Promise<boolean>;
  changePollPicture(
    pollId: string,
    change: PictureChange,
  ): Promise<PublicImage>;
  suggestions(pollId: string): Promise<Suggestion[]>;
  suggest(pollId: string, text: string): Promise<SuggestResult>;
  myBallot(pollId: string): Promise<Ballot | null>;
  results(pollId: string): Promise<Results>;
  cast(pollId: string, ballot: Ballot, publicVote?: true): Promise<CastOutcome>;
  publicVotes(pollId: string, cursor?: string): Promise<PublicVotesPage>;
  removeVote(pollId: string): Promise<RemoveVoteOutcome>;
  /** What the posting form needs for the signed-in account (ADR-0037). */
  creationContext(): Promise<CreationContext>;
  /**
   * Publish a question. `key` is a fresh UUID per intended question, reused
   * on a retry, so an uncertain failure never posts it twice.
   */
  createPoll(key: string, request: NewPollRequest): Promise<Poll>;
  uploadPicture(file: File, signal: AbortSignal): Promise<string>;
}

/** The owner can confirm their email, but the pending password is discarded. */
export type RedeemedVoter = Me & { password?: "owner" };

/** One community an address may sign in to. Mirrors the server's entry. */
export interface CommunityChoice {
  /** What is sent back as `community`, and today also what is shown. */
  id: string;
}

/**
 * Two answers. Usually the link is on its way (anyone with a valid address
 * gets one, ADR-0030). But an address whose domain belongs to several
 * communities is asked which one first (ADR-0023, P2): nothing was sent, and
 * the same request with `community` set is the next step. That is a question,
 * not a failure, which is why it is a result here and not an `ApiError`.
 *
 * There is no `devLink` variant — no implementation can produce one (the
 * server never returns a link in a response body), and a variant nothing can
 * produce is a lie in the type.
 */
export type RequestLinkResult =
  /** `message` is the server's own "check your email" sentence, when it sent one. */
  | { status: "sent"; message?: string }
  | { status: "choose_community"; communities: CommunityChoice[] };

/**
 * The one sentence for a request that got no complete answer: the connection
 * failed before a reply, or the reply was cut off part way. Shared so the
 * same failure reads the same wherever it is caught.
 */
export const UNREACHABLE =
  "Couldn't reach pulse. Check your connection and try again.";

/**
 * How every implementation of `PulseApi` reports a refusal.
 *
 * It lives here, beside the shapes, because it is part of what the client
 * expects the API to speak, not a detail of how one implementation talks: a
 * screen writes one `catch (err) { if (err instanceof ApiError) … }`, and a
 * test double that refuses something has to refuse in this shape too.
 * `status` mirrors the HTTP status the server sent; `message` is the plain
 * sentence to show.
 */
export class ApiError extends Error {
  readonly status: number;
  /**
   * The server's machine-readable `error` slug, when it sent one.
   *
   * Kept deliberately narrow: callers show `message`, never this. It exists so
   * the refusals the UI has to *treat differently* — `link_already_sent`,
   * which is good news rather than a fault, and `unknown_community`, which
   * sends the person back to the email step — can be told apart from every
   * other refusal without matching on a sentence.
   */
  readonly code: string | undefined;
  /** Seconds the server asked to wait (`Retry-After`), when it said. */
  readonly retryAfter: number | undefined;

  constructor(
    status: number,
    message: string,
    code?: string,
    retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}
