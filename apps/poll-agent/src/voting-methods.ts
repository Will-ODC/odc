/**
 * Pluggable voting methods following ODC ADR-0021:
 * every ballot is stored as (optionId, value) integer pairs, and each method
 * supplies validation + pure tallying via VOTE_METHODS.
 */

export type VotingMethodName = "single" | "approval" | "ranked" | "score";
export interface VotePair {
  optionId: string;
  value: number;
}
export interface MethodParams {
  maxSelections?: number | undefined;
  minScore?: number | undefined;
  maxScore?: number | undefined;
  displayHint?: "list" | "rating_scale" | undefined;
}
export interface MethodOptionRef {
  id: string;
  label: string;
}
export interface ResultOptionSummary {
  optionId: string;
  label: string;
  count: number;
  share?: number | undefined;
  average?: number | undefined;
  distribution?: Record<number, number> | undefined;
}
export interface RankedRound {
  round: number;
  counts: Record<string, number>;
  eliminatedOptionId?: string | undefined;
  winnerOptionId?: string | undefined;
}
export interface MethodResults {
  kind: VotingMethodName;
  rounds?: RankedRound[] | undefined;
  winnerOptionId?: string | null | undefined;
  minScore?: number | undefined;
  maxScore?: number | undefined;
}
export interface ComputedTally {
  totalVotes: number;
  counts: ResultOptionSummary[];
  methodResults: MethodResults;
  rankWeights: Map<string, number>;
}
export type BallotValidationResult =
  { ok: true; pairs: VotePair[] } | { ok: false; error: string };
export interface VoteMethodSpec {
  name: VotingMethodName;
  /** Which aggregate reproduces rankWeights on normalized, stored pairs. */
  trendMetric: "firsts" | "selections" | "points";
  validate(
    pairs: VotePair[],
    options: MethodOptionRef[],
    params?: MethodParams,
  ): BallotValidationResult;
  tally(
    ballots: VotePair[][],
    options: MethodOptionRef[],
    params?: MethodParams,
  ): ComputedTally;
}

function validateCommonPairs(
  pairs: VotePair[],
  options: MethodOptionRef[],
): { ok: true } | { ok: false; error: string } {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    return { ok: false, error: "Ballot must include at least one choice" };
  }
  const validIds = new Set(options.map((o) => o.id));
  const seen = new Set<string>();
  for (const p of pairs) {
    if (typeof p.optionId !== "string" || !validIds.has(p.optionId)) {
      return { ok: false, error: `Invalid option "${String(p.optionId)}"` };
    }
    if (seen.has(p.optionId)) {
      return { ok: false, error: `Duplicate option "${p.optionId}" in ballot` };
    }
    if (!Number.isInteger(p.value)) {
      return {
        ok: false,
        error: `Vote value for "${p.optionId}" must be an integer`,
      };
    }
    seen.add(p.optionId);
  }
  if (pairs.length > 1 && pairs.some((p) => p.optionId === "other")) {
    return {
      ok: false,
      error: "Other / Unsure can't be combined with other answers.",
    };
  }
  return { ok: true };
}

function roundShare(count: number, total: number): number {
  return total > 0 ? Math.round((count / total) * 1000) / 1000 : 0;
}

function countShareTally(
  kind: "single" | "approval",
  ballots: VotePair[][],
  options: MethodOptionRef[],
): ComputedTally {
  const map = new Map<string, number>(options.map((o) => [o.id, 0]));
  for (const ballot of ballots) {
    const items = kind === "single" ? ballot.slice(0, 1) : ballot;
    for (const pair of items) {
      if (map.has(pair.optionId)) {
        map.set(pair.optionId, (map.get(pair.optionId) ?? 0) + 1);
      }
    }
  }
  const totalVotes = ballots.length;
  return {
    totalVotes,
    counts: options.map((opt) => {
      const count = map.get(opt.id) ?? 0;
      return {
        optionId: opt.id,
        label: opt.label,
        count,
        share: roundShare(count, totalVotes),
      };
    }),
    methodResults: { kind },
    rankWeights: map,
  };
}

const singleMethod: VoteMethodSpec = {
  name: "single",
  trendMetric: "firsts",
  validate(pairs, options) {
    const common = validateCommonPairs(pairs, options);
    if (!common.ok) return common;
    if (pairs.length !== 1) {
      return {
        ok: false,
        error: "Single-choice polls accept exactly 1 option",
      };
    }
    if (pairs[0]!.value !== 1) {
      return { ok: false, error: "Single-choice vote value must be 1" };
    }
    return { ok: true, pairs: [{ optionId: pairs[0]!.optionId, value: 1 }] };
  },
  tally: (ballots, options) => countShareTally("single", ballots, options),
};

const approvalMethod: VoteMethodSpec = {
  name: "approval",
  trendMetric: "selections",
  validate(pairs, options, params) {
    const common = validateCommonPairs(pairs, options);
    if (!common.ok) return common;
    const maxSel = params?.maxSelections ?? options.length;
    if (pairs.length > maxSel) {
      return {
        ok: false,
        error: `Approval polls allow at most ${maxSel} selections`,
      };
    }
    if (pairs.some((p) => p.value !== 1)) {
      return { ok: false, error: "Approval vote values must be 1" };
    }
    return {
      ok: true,
      pairs: pairs.map((p) => ({ optionId: p.optionId, value: 1 })),
    };
  },
  tally: (ballots, options) => countShareTally("approval", ballots, options),
};

const rankedMethod: VoteMethodSpec = {
  name: "ranked",
  trendMetric: "firsts",
  validate(pairs, options, params) {
    const common = validateCommonPairs(pairs, options);
    if (!common.ok) return common;
    const maxSel = params?.maxSelections ?? options.length;
    if (pairs.length > maxSel) {
      return {
        ok: false,
        error: `Ranked polls allow at most ${maxSel} ranked options`,
      };
    }
    const sorted = [...pairs].sort((a, b) => a.value - b.value);
    for (let i = 0; i < sorted.length; i += 1) {
      if (sorted[i]!.value !== i + 1) {
        return {
          ok: false,
          error: "Ranks must be contiguous integers starting at 1",
        };
      }
    }
    return { ok: true, pairs: sorted };
  },
  tally(ballots, options) {
    const totalVotes = ballots.length;
    const firstChoice = new Map<string, number>(options.map((o) => [o.id, 0]));
    const ordered = ballots.map((b) =>
      [...b].sort((a, x) => a.value - x.value).map((p) => p.optionId),
    );
    for (const b of ordered) {
      if (b[0] && firstChoice.has(b[0])) {
        firstChoice.set(b[0], (firstChoice.get(b[0]) ?? 0) + 1);
      }
    }

    const active = new Set(options.map((o) => o.id));
    const rounds: RankedRound[] = [];
    let winnerOptionId: string | null = null;
    for (let r = 1; totalVotes > 0 && r <= options.length && active.size; r++) {
      const roundCounts: Record<string, number> = {};
      for (const id of active) roundCounts[id] = 0;
      let activeTotal = 0;
      for (const b of ordered) {
        const pick = b.find((id) => active.has(id));
        if (pick) {
          roundCounts[pick] = (roundCounts[pick] ?? 0) + 1;
          activeTotal += 1;
        }
      }
      if (activeTotal === 0) {
        rounds.push({ round: r, counts: roundCounts });
        break;
      }
      const entries = Object.entries(roundCounts);
      const top = entries.reduce((best, cur) =>
        cur[1] > best[1] ? cur : best,
      );
      if (top[1] * 2 > activeTotal || active.size === 1) {
        winnerOptionId = top[0];
        rounds.push({ round: r, counts: roundCounts, winnerOptionId });
        break;
      }
      let lowest = entries[entries.length - 1]!;
      for (let i = entries.length - 2; i >= 0; i -= 1) {
        if (entries[i]![1] < lowest[1]) lowest = entries[i]!;
      }
      rounds.push({
        round: r,
        counts: roundCounts,
        eliminatedOptionId: lowest[0],
      });
      active.delete(lowest[0]);
    }

    return {
      totalVotes,
      counts: options.map((opt) => {
        const count = firstChoice.get(opt.id) ?? 0;
        return {
          optionId: opt.id,
          label: opt.label,
          count,
          share: roundShare(count, totalVotes),
        };
      }),
      methodResults: { kind: "ranked", rounds, winnerOptionId },
      rankWeights: firstChoice,
    };
  },
};

const scoreMethod: VoteMethodSpec = {
  name: "score",
  trendMetric: "points",
  validate(pairs, options, params) {
    const common = validateCommonPairs(pairs, options);
    if (!common.ok) return common;
    const minScore = params?.minScore ?? 1;
    const maxScore = params?.maxScore ?? 5;
    for (const p of pairs) {
      if (p.optionId === "other" && p.value !== minScore) {
        return {
          ok: false,
          error: `The score for Other / Unsure must be ${minScore}.`,
        };
      }
      if (p.value < minScore || p.value > maxScore) {
        return {
          ok: false,
          error: `Score for "${p.optionId}" must be between ${minScore} and ${maxScore}`,
        };
      }
    }
    return {
      ok: true,
      pairs: pairs.map((p) => ({ optionId: p.optionId, value: p.value })),
    };
  },
  tally(ballots, options, params) {
    const minScore = params?.minScore ?? 1;
    const maxScore = params?.maxScore ?? 5;
    const sums = new Map<string, number>();
    const counts = new Map<string, number>(options.map((o) => [o.id, 0]));
    const dists = new Map<string, Record<number, number>>();
    for (const opt of options) {
      if (opt.id === "other") continue;
      sums.set(opt.id, 0);
      const dist: Record<number, number> = {};
      for (let s = minScore; s <= maxScore; s += 1) dist[s] = 0;
      dists.set(opt.id, dist);
    }
    for (const ballot of ballots) {
      for (const p of ballot) {
        if (!counts.has(p.optionId)) continue;
        counts.set(p.optionId, (counts.get(p.optionId) ?? 0) + 1);
        if (p.optionId === "other") continue;
        sums.set(p.optionId, (sums.get(p.optionId) ?? 0) + p.value);
        const dist = dists.get(p.optionId)!;
        dist[p.value] = (dist[p.value] ?? 0) + 1;
      }
    }
    return {
      totalVotes: ballots.length,
      counts: options.map((opt) => {
        const count = counts.get(opt.id) ?? 0;
        const row = { optionId: opt.id, label: opt.label, count };
        if (opt.id === "other") return row;
        const sum = sums.get(opt.id) ?? 0;
        return {
          ...row,
          average: count > 0 ? Math.round((sum / count) * 100) / 100 : 0,
          distribution: dists.get(opt.id),
        };
      }),
      methodResults: { kind: "score", minScore, maxScore },
      rankWeights: sums,
    };
  },
};

export const VOTE_METHODS: Record<VotingMethodName, VoteMethodSpec> = {
  single: singleMethod,
  approval: approvalMethod,
  ranked: rankedMethod,
  score: scoreMethod,
};

export function getVoteMethod(name: string): VoteMethodSpec | undefined {
  return Object.hasOwn(VOTE_METHODS, name)
    ? VOTE_METHODS[name as VotingMethodName]
    : undefined;
}
