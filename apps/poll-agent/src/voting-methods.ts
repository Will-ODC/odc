/**
 * Pluggable voting methods following ODC ADR-0021:
 * every ballot is stored as a set of (optionId, value) integer pairs, and each
 * method contributes validation + pure tallying through a registry.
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
  /** Primary numeric weight per option for trending rank sorting. */
  rankWeights: Map<string, number>;
}

export type BallotValidationResult =
  { ok: true; pairs: VotePair[] } | { ok: false; error: string };

export interface VoteMethodSpec {
  name: VotingMethodName;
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
): { ok: true; optionIds: Set<string> } | { ok: false; error: string } {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    return { ok: false, error: "Ballot must include at least one choice" };
  }
  const validIds = new Set(options.map((o) => o.id));
  const seen = new Set<string>();
  for (const pair of pairs) {
    if (typeof pair.optionId !== "string" || !validIds.has(pair.optionId)) {
      return {
        ok: false,
        error: `Invalid option "${String(pair.optionId)}"`,
      };
    }
    if (seen.has(pair.optionId)) {
      return {
        ok: false,
        error: `Duplicate option "${pair.optionId}" in ballot`,
      };
    }
    if (!Number.isInteger(pair.value)) {
      return {
        ok: false,
        error: `Vote value for "${pair.optionId}" must be an integer`,
      };
    }
    seen.add(pair.optionId);
  }
  return { ok: true, optionIds: seen };
}

function roundShare(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((count / total) * 1000) / 1000;
}

const singleMethod: VoteMethodSpec = {
  name: "single",
  validate(pairs, options) {
    const common = validateCommonPairs(pairs, options);
    if (!common.ok) return common;
    if (pairs.length !== 1) {
      return {
        ok: false,
        error: "Single-choice polls accept exactly 1 option",
      };
    }
    const only = pairs[0]!;
    if (only.value !== 1) {
      return { ok: false, error: "Single-choice vote value must be 1" };
    }
    return { ok: true, pairs: [{ optionId: only.optionId, value: 1 }] };
  },
  tally(ballots, options) {
    const countsMap = new Map<string, number>();
    for (const opt of options) countsMap.set(opt.id, 0);
    for (const ballot of ballots) {
      const first = ballot[0];
      if (first && countsMap.has(first.optionId)) {
        countsMap.set(first.optionId, (countsMap.get(first.optionId) ?? 0) + 1);
      }
    }
    const totalVotes = ballots.length;
    return {
      totalVotes,
      counts: options.map((opt) => {
        const count = countsMap.get(opt.id) ?? 0;
        return {
          optionId: opt.id,
          label: opt.label,
          count,
          share: roundShare(count, totalVotes),
        };
      }),
      methodResults: { kind: "single" },
      rankWeights: countsMap,
    };
  },
};

const approvalMethod: VoteMethodSpec = {
  name: "approval",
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
    for (const pair of pairs) {
      if (pair.value !== 1) {
        return { ok: false, error: "Approval vote values must be 1" };
      }
    }
    return {
      ok: true,
      pairs: pairs.map((p) => ({ optionId: p.optionId, value: 1 })),
    };
  },
  tally(ballots, options) {
    const countsMap = new Map<string, number>();
    for (const opt of options) countsMap.set(opt.id, 0);
    for (const ballot of ballots) {
      for (const pair of ballot) {
        if (countsMap.has(pair.optionId)) {
          countsMap.set(pair.optionId, (countsMap.get(pair.optionId) ?? 0) + 1);
        }
      }
    }
    const totalVotes = ballots.length;
    return {
      totalVotes,
      counts: options.map((opt) => {
        const count = countsMap.get(opt.id) ?? 0;
        return {
          optionId: opt.id,
          label: opt.label,
          count,
          share: roundShare(count, totalVotes),
        };
      }),
      methodResults: { kind: "approval" },
      rankWeights: countsMap,
    };
  },
};

const rankedMethod: VoteMethodSpec = {
  name: "ranked",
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
    const ranks = pairs.map((p) => p.value).sort((a, b) => a - b);
    for (let i = 0; i < ranks.length; i += 1) {
      if (ranks[i] !== i + 1) {
        return {
          ok: false,
          error: "Ranks must be contiguous integers starting at 1",
        };
      }
    }
    const sorted = [...pairs].sort((a, b) => a.value - b.value);
    return { ok: true, pairs: sorted };
  },
  tally(ballots, options) {
    const totalVotes = ballots.length;
    const firstChoice = new Map<string, number>();
    for (const opt of options) firstChoice.set(opt.id, 0);

    const orderedBallots = ballots.map((b) =>
      [...b].sort((a, bPair) => a.value - bPair.value).map((p) => p.optionId),
    );
    for (const b of orderedBallots) {
      const top = b[0];
      if (top && firstChoice.has(top)) {
        firstChoice.set(top, (firstChoice.get(top) ?? 0) + 1);
      }
    }

    // Instant-Runoff Voting (IRV) rounds.
    const active = new Set(options.map((o) => o.id));
    const rounds: RankedRound[] = [];
    let winnerOptionId: string | null = null;

    if (totalVotes > 0 && active.size > 0) {
      for (let roundNum = 1; roundNum <= options.length; roundNum += 1) {
        const roundCounts: Record<string, number> = {};
        for (const id of active) roundCounts[id] = 0;
        let activeTotal = 0;

        for (const b of orderedBallots) {
          const pick = b.find((id) => active.has(id));
          if (pick) {
            roundCounts[pick] = (roundCounts[pick] ?? 0) + 1;
            activeTotal += 1;
          }
        }

        if (activeTotal === 0) {
          rounds.push({ round: roundNum, counts: roundCounts });
          break;
        }

        const entries = Object.entries(roundCounts);
        const topEntry = entries.reduce((best, cur) =>
          cur[1] > best[1] ? cur : best,
        );
        if (topEntry[1] * 2 > activeTotal || active.size === 1) {
          winnerOptionId = topEntry[0];
          rounds.push({
            round: roundNum,
            counts: roundCounts,
            winnerOptionId,
          });
          break;
        }

        // Eliminate lowest-scoring active candidate (deterministic tie-break by option order).
        let lowestId = entries[entries.length - 1]![0];
        let lowestCount = entries[entries.length - 1]![1];
        for (let i = entries.length - 2; i >= 0; i -= 1) {
          const entry = entries[i]!;
          if (entry[1] < lowestCount) {
            lowestCount = entry[1];
            lowestId = entry[0];
          }
        }
        rounds.push({
          round: roundNum,
          counts: roundCounts,
          eliminatedOptionId: lowestId,
        });
        active.delete(lowestId);
      }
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
      methodResults: {
        kind: "ranked",
        rounds,
        winnerOptionId,
      },
      rankWeights: firstChoice,
    };
  },
};

const scoreMethod: VoteMethodSpec = {
  name: "score",
  validate(pairs, options, params) {
    const common = validateCommonPairs(pairs, options);
    if (!common.ok) return common;
    const minScore = params?.minScore ?? 1;
    const maxScore = params?.maxScore ?? 5;
    for (const pair of pairs) {
      if (pair.value < minScore || pair.value > maxScore) {
        return {
          ok: false,
          error: `Score for "${pair.optionId}" must be between ${minScore} and ${maxScore}`,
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
    const counts = new Map<string, number>();
    const dists = new Map<string, Record<number, number>>();

    for (const opt of options) {
      sums.set(opt.id, 0);
      counts.set(opt.id, 0);
      const dist: Record<number, number> = {};
      for (let s = minScore; s <= maxScore; s += 1) dist[s] = 0;
      dists.set(opt.id, dist);
    }

    for (const ballot of ballots) {
      for (const pair of ballot) {
        if (!sums.has(pair.optionId)) continue;
        sums.set(pair.optionId, (sums.get(pair.optionId) ?? 0) + pair.value);
        counts.set(pair.optionId, (counts.get(pair.optionId) ?? 0) + 1);
        const dist = dists.get(pair.optionId)!;
        dist[pair.value] = (dist[pair.value] ?? 0) + 1;
      }
    }

    const totalVotes = ballots.length;
    return {
      totalVotes,
      counts: options.map((opt) => {
        const count = counts.get(opt.id) ?? 0;
        const sum = sums.get(opt.id) ?? 0;
        const average = count > 0 ? Math.round((sum / count) * 100) / 100 : 0;
        return {
          optionId: opt.id,
          label: opt.label,
          count,
          average,
          distribution: dists.get(opt.id),
        };
      }),
      methodResults: {
        kind: "score",
        minScore,
        maxScore,
      },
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
