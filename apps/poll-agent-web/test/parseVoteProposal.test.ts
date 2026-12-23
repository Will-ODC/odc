import { describe, expect, it } from "vitest";
import type { VotingMethodName } from "../src/api.js";
import { parseVoteProposal } from "../src/parseVoteProposal.js";

const themes = [
  { optionId: "lighting", label: "Night trail lighting", summary: "" },
  { optionId: "dog-park", label: " Fenced dog park ", summary: "" },
];

const parse = (
  method: VotingMethodName | undefined,
  args: Record<string, unknown>,
) => parseVoteProposal({ themes, ...(method ? { method } : {}) }, args);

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

  it("needs a rating, not a lone optionId, on a score poll", () => {
    expect(parse("score", { optionId: "lighting" })).toEqual(
      invalid("Provide valid pairs for this score poll"),
    );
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
      invalid("Provide valid pairs for this ranked poll"),
    );
  });
});
