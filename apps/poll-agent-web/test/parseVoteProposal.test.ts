import { describe, expect, it } from "vitest";
import type { MethodParams, VotingMethodName } from "../src/api.js";
import { parseVoteProposal } from "../src/parseVoteProposal.js";

const themes = [
  { optionId: "lighting", label: "Night trail lighting", summary: "" },
  { optionId: "dog-park", label: " Fenced dog park ", summary: "" },
  { optionId: "other", label: "Other / Unsure", summary: "" },
];

const parse = (
  method: VotingMethodName | undefined,
  args: Record<string, unknown>,
  methodParams: MethodParams = {},
) =>
  parseVoteProposal(
    { themes, methodParams, ...(method ? { method } : {}) },
    args,
  );

const ballot = (...pairs: Array<[string, number]>) => ({
  kind: "ballot",
  pairs: pairs.map(([optionId, value]) => ({ optionId, value })),
});
const invalid = (error: string) => ({ kind: "invalid", error });

describe("parseVoteProposal: Pick one polls", () => {
  it.each([
    ["an id", { optionId: "dog-park" }],
    ["an id with outer spaces", { optionId: " dog-park " }],
    ["a label in any case", { optionId: "FENCED DOG PARK" }],
    ["the first label", { optionLabels: ["Fenced dog park", "lighting"] }],
    ["the first pair", { pairs: [{ optionId: "dog-park", value: 1 }] }],
    [
      "the first pair not marked 0",
      {
        pairs: [
          { optionId: "lighting", value: 0 },
          { optionId: "dog-park", value: 1 },
        ],
      },
    ],
    [
      "optionId ahead of labels",
      { optionId: "dog-park", optionLabels: ["lighting"] },
    ],
    [
      "a valid label when optionId is unknown",
      { optionId: "nope", optionLabels: ["dog-park"] },
    ],
  ])("resolves %s", (_name, args) => {
    const expected = { kind: "option", optionId: "dog-park" };
    expect(parse("single", args)).toEqual(expected);
    expect(parse(undefined, args)).toEqual(expected);
  });

  it.each([{}, { optionId: "nope" }, { optionId: 7 }, { optionLabels: [] }])(
    "rejects %o",
    (args) => {
      expect(parse("single", args)).toEqual(
        invalid("Unknown optionId for this poll"),
      );
    },
  );

  it("asks for a pick when every pair is marked 0", () => {
    const pairs = [{ optionId: "lighting", value: 0 }];
    expect(parse("single", { pairs })).toEqual(
      invalid("Pick at least one option on this poll"),
    );
  });

  it("rejects an unknown label even beside a valid optionId", () => {
    expect(
      parse("single", { optionId: "lighting", optionLabels: ["Pool"] }),
    ).toEqual(invalid("Unknown option: Pool"));
  });
});

describe("parseVoteProposal: other polls", () => {
  it.each(["approval", "ranked", "score"] as const)(
    "%s: keeps pairs in order with their values",
    (method) => {
      expect(
        parse(method, {
          pairs: [
            { optionId: "Fenced dog park", value: 2 },
            { optionId: "lighting", value: "1" },
          ],
        }),
      ).toEqual(ballot(["dog-park", 2], ["lighting", 1]));
    },
  );

  it("gives every label a value of 1", () => {
    expect(
      parse("approval", { optionLabels: ["lighting", "Fenced dog park"] }),
    ).toEqual(ballot(["lighting", 1], ["dog-park", 1]));
  });

  it("uses pairs over labels when both are given", () => {
    expect(
      parse("approval", {
        pairs: [{ optionId: "lighting", value: 1 }],
        optionLabels: ["dog-park"],
      }),
    ).toEqual(ballot(["lighting", 1]));
  });

  it.each(["approval", "ranked"] as const)(
    "%s: accepts a lone optionId",
    (method) => {
      expect(parse(method, { optionId: "lighting" })).toEqual(
        ballot(["lighting", 1]),
      );
    },
  );

  it("needs ratings, not just options, on a score poll", () => {
    const error = invalid(
      "Send pairs that rate at least one option from 1 to 5",
    );
    expect(parse("score", { optionId: "lighting" })).toEqual(error);
    for (const optionLabels of [["lighting"], ["other", "lighting"]]) {
      expect(parse("score", { optionLabels })).toEqual(error);
    }
  });

  it.each([
    ["an unknown option", { optionId: "Pool", value: 1 }, "Pool"],
    ["a fraction", { optionId: "lighting", value: 1.5 }, "lighting"],
    ["a missing value", { optionId: "lighting" }, "lighting"],
    ["a missing option", { value: 1 }, ""],
  ])("rejects the whole ballot for %s", (_name, bad, shown) => {
    expect(
      parse("ranked", { pairs: [{ optionId: "dog-park", value: 1 }, bad] }),
    ).toEqual(invalid(`Invalid option or value: ${shown}`));
  });

  it("ignores entries that are not objects, and rejects when none are left", () => {
    expect(
      parse("ranked", {
        pairs: [null, "x", { optionId: "lighting", value: 1 }],
      }),
    ).toEqual(ballot(["lighting", 1]));
    expect(parse("ranked", { pairs: [null, "x"] })).toEqual(
      invalid("Pick at least one option on this poll"),
    );
  });
});

describe("parseVoteProposal: the poll's limits", () => {
  const pairs = (...list: Array<[string, number]>) => ({
    pairs: list.map(([optionId, value]) => ({ optionId, value })),
  });

  it.each([
    ["the default range", {}, 0, 6, "1 to 5"],
    ["the poll's own range", { minScore: 0, maxScore: 10 }, -1, 11, "0 to 10"],
  ])("score: rejects ratings outside %s", (_name, params, low, high, range) => {
    for (const value of [low, high]) {
      expect(
        parse("score", pairs(["lighting", 3], ["dog-park", value]), params),
      ).toEqual(invalid(`Rate Fenced dog park from ${range}`));
    }
    for (const value of [low + 1, high - 1]) {
      expect(parse("score", pairs(["lighting", value]), params)).toEqual(
        ballot(["lighting", value]),
      );
    }
  });

  it.each(["approval", "ranked"] as const)(
    "%s: rejects more picks than the poll allows, however they are sent",
    (method) => {
      const error = invalid("This poll allows at most 1 pick, not 2");
      const both = pairs(["lighting", 1], ["dog-park", 2]);
      const labels = { optionLabels: ["lighting", "dog-park"] };
      expect(parse(method, both, { maxSelections: 1 })).toEqual(error);
      expect(parse(method, labels, { maxSelections: 1 })).toEqual(error);
      expect(parse(method, both, { maxSelections: 2 })).toEqual(
        ballot(["lighting", 1], ["dog-park", 2]),
      );
    },
  );

  it.each(["approval", "ranked", "score"] as const)(
    "%s: rejects an option given twice, or Other / Unsure with others",
    (method) => {
      expect(
        parse(method, pairs(["dog-park", 1], ["Fenced dog park", 2])),
      ).toEqual(invalid("Fenced dog park is listed more than once"));
      expect(parse(method, pairs(["lighting", 1], ["other", 1]))).toEqual(
        invalid("Other / Unsure can't be combined with other answers"),
      );
    },
  );

  it("approval: reads a value of 0 as not picked", () => {
    const params = { maxSelections: 1 };
    const yes = ballot(["lighting", 1]);
    for (const no of ["dog-park", "other"]) {
      const answer = pairs([no, 0], ["lighting", 1]);
      expect(parse("approval", answer, params)).toEqual(yes);
      expect(parse("approval", answer)).toEqual(yes);
    }
    expect(parse("approval", pairs(["lighting", 0]))).toEqual(
      invalid("Pick at least one option on this poll"),
    );
  });

  it("score: accepts Other / Unsure alone, whatever its value", () => {
    expect(parse("score", pairs(["other", 0]))).toEqual(ballot(["other", 0]));
    expect(parse("score", { optionLabels: ["Other / Unsure"] })).toEqual(
      ballot(["other", 1]),
    );
  });
});
