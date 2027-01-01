import assert from "node:assert/strict";
import type { PollStore } from "../src/store.js";

export async function castListBallots(store: PollStore) {
  let voter = 0;
  // Compare the grouped list query with full tallies, including second
  // choices, a ranking submitted out of order and sums unlike averages.
  async function vote(pollId: string, scores: Record<string, number>) {
    const session = await store.createSession(pollId, `v-secret-${++voter}`);
    assert.ok(session);
    await store.recordBallot(
      session.id,
      Object.entries(scores).map(([optionId, value]) => ({
        optionId,
        value,
      })),
    );
  }
  await vote("meeting-format", { hybrid: 1, async: 1 });
  await vote("meeting-format", { async: 1 });
  await vote("transit-priority", { "bus-freq": 2, parking: 1 });
  await vote("transit-priority", { "bike-lanes": 1, "bus-freq": 2 });
  await vote("park-satisfaction", { trails: 2, parks: 5, library: 3 });
  await vote("park-satisfaction", { trails: 1, library: 3 });
  await vote("park-satisfaction", { other: 1 });
}
