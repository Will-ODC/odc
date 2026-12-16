import type {
  ChoiceResult,
  Poll,
  PulseApi,
  Results,
  SuggestResult,
  Suggestion,
} from "../src/api/types.js";

export function poll(over: Partial<Poll> = {}): Poll {
  return {
    id: "ads-free",
    question: "Should the ODC stay free of paid ads?",
    choices: ["No", "Yes"],
    method: "single",
    next: [null, null],
    acceptsSuggestions: false,
    closesAt: null,
    open: true,
    image: { kind: "tile" },
    ...over,
  };
}

/**
 * A real `Results`, not `{} as Results`.
 *
 * It used to be the empty cast, which typechecked and was a lie: nothing read
 * it, so nothing noticed. The moment a screen actually rendered the counts it
 * would have thrown on `results.choices`. A stub that cannot be rendered is a
 * test that is not testing the thing.
 */
/**
 * A choice's confirmed figures default to none (ADR-0040): most tests are
 * about the full count, and nobody having confirmed is the server's own
 * answer when nobody has.
 */
type ChoiceOver = Omit<ChoiceResult, "confirmedCount" | "confirmedShare"> &
  Partial<Pick<ChoiceResult, "confirmedCount" | "confirmedShare">>;

export function results(
  over: Partial<Omit<Results, "choices">> & { choices?: ChoiceOver[] } = {},
): Results {
  const base = poll();
  const { choices, ...rest } = over;
  return {
    pollId: base.id,
    question: base.question,
    method: base.method,
    voters: 0,
    confirmedVoters: 0,
    ...rest,
    choices: (
      choices ??
      base.choices.map((label, index) => ({
        index,
        label,
        count: 0,
        share: 0,
      }))
    ).map((choice) => ({ confirmedCount: 0, confirmedShare: 0, ...choice })),
  };
}

/** Nobody has voted yet, in the shape the server would really send. */
export const EMPTY_RESULTS: Results = results();

/**
 * What the server really returns to the person who just voted: at least one
 * voter, because their own vote is in it. `EMPTY_RESULTS` is a shape no cast
 * can answer with - handing it back from `cast` made every voting test render
 * "0 people so far", which is a state the panel's own comment calls impossible.
 */
export const CAST_RESULTS: Results = results({
  voters: 1,
  choices: results().choices.map((choice) =>
    choice.index === 1 ? { ...choice, count: 1, share: 100 } : choice,
  ),
});

/** A cast the server would really answer with: this choice, these counts. */
export function counted(choice: number, of: Results) {
  return { status: "counted" as const, ballot: [choice], results: of };
}

/**
 * A plain object is enough: `PulseApi` is structural, so a stub does not have
 * to extend anything. Anything a test has not said the screen may call rejects
 * loudly rather than quietly answering — except `me`, `myBallot` and
 * `myVotes`, which answer "nobody signed in", "no ballot here" and "no saved
 * answers". Every conversation asks all three, for the bar across the top and
 * the Answered list (#484), and a fresh browser is the ordinary case, not a
 * mistake to flag. Tests that cast a vote supply their expected outcome.
 */
export function stubApi(over: Partial<PulseApi> = {}): PulseApi {
  const unused = (name: string) => () =>
    Promise.reject(new Error(`the ballot should not call ${name}`));
  return {
    pollAgentInfo: unused("pollAgentInfo"),
    connectPollAgent: unused("connectPollAgent"),
    profile: unused("profile"),
    myProfile: unused("myProfile"),
    saveProfile: unused("saveProfile"),
    listPolls: unused("listPolls"),
    myVotes: () => Promise.resolve({ votes: [], nextCursor: null }),
    poll: () => Promise.resolve(poll()),
    pollPictureAccess: async () => false,
    changePollPicture: unused("changePollPicture"),
    cast: unused("cast"),
    suggestions: () => Promise.resolve([] as Suggestion[]),
    suggest: () =>
      Promise.resolve({
        status: "added",
        suggestion: { id: "s1", text: "something", count: 1 },
        related: [],
      } satisfies SuggestResult),
    requestLink: unused("requestLink"),
    savePassword: unused("savePassword"),
    removePassword: unused("removePassword"),
    signInProviders: async () => ({ password: false }),
    signInWithPassword: unused("signInWithPassword"),
    signUp: unused("signUp"),
    checkLink: unused("checkLink"),
    redeem: unused("redeem"),
    // Nobody signed in: what the server says to a browser with no session.
    me: () => Promise.resolve(null),
    account: async () => null,
    signOut: unused("signOut"),
    myBallot: () => Promise.resolve(null),
    results: unused("results"),
    publicVotes: unused("publicVotes"),
    removeVote: unused("removeVote"),
    creationContext: unused("creationContext"),
    createPoll: unused("createPoll"),
    uploadPicture: unused("uploadPicture"),
    ...over,
  };
}

/** Answers each poll id from a map, and 404s anything else. */
export function graph(polls: Poll[]): (id: string) => Promise<Poll> {
  const byId = new Map(polls.map((one) => [one.id, one]));
  return async (id: string) => {
    const found = byId.get(id);
    if (!found) throw new Error(`no such poll: ${id}`);
    return found;
  };
}
