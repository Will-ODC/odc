import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import {
  InMemoryContributionsStore,
  MemoryContributionRepository,
} from "../src/contributions/memory-store.js";
import {
  PostgresContributionsStore,
  PostgresContributionRepository,
} from "../src/contributions/pg-store.js";
import { ContributionsStore } from "../src/contributions/store.js";
import { InMemoryVoterStore } from "../src/identity/store.js";
import { PostgresVoterStore } from "../src/identity/pg-store.js";
import { InMemoryVotingStore } from "../src/voting/store.js";
import {
  InMemoryImageStore,
  memoryImageDatabase,
} from "../src/images/store.js";
import { PostgresImageStore } from "../src/images/pg-store.js";
import { PENDING_TTL_MS } from "../src/images/limits.js";
import { processImage } from "../src/images/process.js";
import { picture } from "./support/images.js";
import {
  creationSchema,
  parse,
  listQuery,
} from "../src/contributions/input.js";
import { atBarrier } from "./support/barrier.js";
import { databaseSkip, migratedSchema } from "./support/database.js";
const at = new Date("2026-11-10T12:00:00.000Z");
const owner = { voterId: "private-owner", sessionGeneration: 0 };
const helper = { voterId: "private-helper", sessionGeneration: 0 };
const otherHelper = { voterId: "private-other-helper", sessionGeneration: 0 };
const project = {
  title: "Community garden",
  description: "Grow vegetables together",
  communityBenefit: "Fresh food for neighbours",
  needs: "Help building beds",
  kind: "project",
  organizerName: "Ada",
};
const commercial = {
  currency: "CAD",
  regularPriceMinor: 10000,
  offeredPriceMinor: 8000,
  referenceUrl: "https://example.test/price",
  terms: "Both prices include mandatory charges for the same item.",
};
async function setup(t: TestContext, kind: "memory" | "postgres") {
  let clock = at;
  const pool = kind === "postgres" ? await migratedSchema(t) : undefined;
  const voters = pool ? new PostgresVoterStore(pool) : new InMemoryVoterStore();
  const votes = new InMemoryVotingStore();
  for (const actor of [owner, helper, otherHelper])
    await voters.create(
      {
        id: actor.voterId,
        community: null,
        assurance: "email",
        claimedAt: at,
        proofEmailsOptIn: false,
      },
      { kind: "email", value: `${actor.voterId}@example.test`, verifiedAt: at },
    );
  const repository = pool
    ? new PostgresContributionRepository(pool)
    : new MemoryContributionRepository(
        voters as InMemoryVoterStore,
        votes,
        new Map([["campus", "Campus"]]),
      );
  const store = new ContributionsStore(repository, () => clock);
  const other = pool
    ? new PostgresContributionsStore(pool, () => clock)
    : store;
  return {
    store,
    other,
    repository,
    images: pool
      ? new PostgresImageStore(pool, { clock: () => clock })
      : new InMemoryImageStore(voters as InMemoryVoterStore, votes, {
          clock: () => clock,
        }),
    memoryPictures: memoryImageDatabase(votes),
    voters,
    pool,
    setTime: (value: Date) => {
      clock = value;
    },
  };
}
for (const kind of ["memory", "postgres"] as const) {
  const opts = { skip: kind === "postgres" ? databaseSkip : false };
  test(
    `${kind}: contribution pictures follow the current link and replay does not reattach`,
    opts,
    async (t) => {
      const { store, other, images, pool, memoryPictures, setTime } =
        await setup(t, kind);
      const processed = await processImage(await picture("jpeg"));
      const first = await images.savePending(owner, processed);
      const second = await images.savePending(owner, processed);
      const foreign = await images.savePending(helper, processed);
      const attach = (id: string) => ({ id, alt: " Garden beds " });
      const key = randomUUID();

      await assert.rejects(
        store.create(owner, key, { ...project, image: attach(foreign.id) }),
        {
          message: "image_unavailable",
        },
      );
      assert.deepEqual((await store.list({})).contributions, []);
      const input = { ...project, image: attach(first.id) };
      const { contribution } = await store.create(owner, key, input);
      const { id, image } = contribution;
      assert.equal(image.kind, "upload");
      if (image.kind !== "upload") throw new Error("expected upload");
      assert.equal(image.alt, "Garden beds");
      assert.equal(
        (await images.servable(first.id, "thumb"))?.sha256,
        processed.thumb.sha256,
      );
      assert.deepEqual(
        (await other.listByOwner(owner.voterId, {})).contributions[0]?.image,
        image,
      );
      await assert.rejects(store.create(owner, randomUUID(), input), {
        message: "image_unavailable",
      });
      await assert.rejects(
        store.create(owner, key, { ...project, image: attach(second.id) }),
        {
          message: "idempotency_conflict",
        },
      );

      setTime(new Date(at.getTime() + PENDING_TTL_MS));
      await assert.rejects(store.replacePicture(owner, id, attach(second.id)), {
        message: "image_unavailable",
      });
      assert.deepEqual((await store.detail(id)).contribution.image, image);
      const replacementImage = await processImage(
        await picture("jpeg", 300, 400),
      );
      const replacement = await images.savePending(owner, replacementImage);
      const replaced = await other.replacePicture(
        owner,
        id,
        attach(replacement.id),
      );
      assert.equal(await images.servable(first.id, "display"), undefined);
      assert.equal(
        (await images.servable(replacement.id, "display"))?.sha256,
        replacementImage.display.sha256,
      );
      const replay = await store.create(owner, key, input);
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.contribution.image, replaced.image);

      const tile = { image: { kind: "tile" } };
      assert.deepEqual(await other.removePicture(owner, id), tile);
      assert.deepEqual(await other.removePicture(owner, id), tile);
      assert.deepEqual(
        (await store.create(owner, key, input)).contribution.image,
        tile.image,
      );
      for (const removed of [first.id, replacement.id]) {
        if (pool) {
          assert.equal(
            (await pool.query("select 1 from image where id = $1", [removed]))
              .rowCount,
            0,
          );
          assert.equal(
            (
              await pool.query(
                "select 1 from image_bytes where image_id = $1",
                [removed],
              )
            ).rowCount,
            0,
          );
        } else {
          assert.equal(memoryPictures.images.has(removed), false);
        }
      }
      const audit = pool
        ? (
            await pool.query(
              `select action, image_id as "imageId", image_sha256 as "imageSha256"
           from content_change where target_kind = 'contribution' and target_id = $1`,
              [id],
            )
          ).rows
        : memoryPictures.changes.map(({ action, imageId, imageSha256 }) => ({
            action,
            imageId,
            imageSha256,
          }));
      assert.deepEqual(
        audit.sort((a, b) => a.action.localeCompare(b.action)),
        [
          {
            action: "image_attach",
            imageId: first.id,
            imageSha256: processed.display.sha256,
          },
          {
            action: "image_remove",
            imageId: replacement.id,
            imageSha256: replacementImage.display.sha256,
          },
          {
            action: "image_replace",
            imageId: replacement.id,
            imageSha256: replacementImage.display.sha256,
          },
        ],
      );
      if (pool) {
        const row = (
          await pool.query(
            "select image_id, public_record from contribution where id = $1",
            [id],
          )
        ).rows[0];
        assert.equal(row.image_id, null);
        assert.equal("image" in row.public_record, false);
      }
    },
  );

  test(
    `${kind}: publish, participate, close and report preserve identity and history`,
    opts,
    async (t) => {
      const { store } = await setup(t, kind);
      const created = await store.create(owner, randomUUID(), project);
      const id = created.contribution.id;
      assert.equal(created.contribution.community.id, "pulse-general");
      assert.equal((await store.detail(id, helper.voterId)).canManage, false);
      assert.equal((await store.detail(id, owner.voterId)).canManage, true);
      await store.participate(helper, id, randomUUID(), {
        displayName: "Jo",
        kind: "help",
        message: "I can build a bed.",
      });
      await assert.rejects(
        store.update(helper, id, randomUUID(), {
          message: "Done",
          status: "completed",
        }),
        { message: "organizer_required" },
      );
      await store.update(owner, id, randomUUID(), {
        message: "Beds built",
        status: "completed",
        evidenceUrl: "https://example.test/photo",
      });
      await assert.rejects(
        store.participate(helper, id, randomUUID(), {
          displayName: "Jo",
          kind: "pledge",
          message: "More wood",
        }),
        { message: "closed" },
      );
      await store.participate(helper, id, randomUUID(), {
        displayName: "Jo",
        kind: "report",
        message: "I built two beds.",
      });
      const result = await store.detail(id);
      assert.equal(result.contribution.participations.length, 2);
      assert.equal(result.contribution.updates.length, 1);
      assert.equal(result.contribution.status, "completed");
      assert.doesNotMatch(
        JSON.stringify(result),
        /private-owner|private-helper|sessionGeneration|ownerId/,
      );
      assert.ok(
        !("participations" in (await store.list({})).contributions[0]!),
      );
    },
  );
  test(
    `${kind}: owner listing keys by account rather than organizer name`,
    opts,
    async (t) => {
      const { store, setTime } = await setup(t, kind);
      const first = await store.create(owner, randomUUID(), project);
      setTime(new Date(at.getTime() + 1));
      await store.create(helper, randomUUID(), {
        ...project,
        title: "Someone else's project",
        organizerName: project.organizerName,
      });
      const page = await store.listByOwner(owner.voterId, {});
      assert.deepEqual(
        page.contributions.map((row) => row.id),
        [first.contribution.id],
      );
      assert.doesNotMatch(JSON.stringify(page), /private-owner|private-helper/);
    },
  );
  test(
    `${kind}: owner listing pages one account's rows in order past interleaved rows`,
    opts,
    async (t) => {
      const { store, setTime } = await setup(t, kind);
      const mine: { id: string; createdAt: string }[] = [];
      // One publication per hour per account stays under the posting limit;
      // the other account publishes at the same instants, and one hour has two
      // of the owner's rows so the id tie-break is crossed too.
      for (let hour = 0; hour < 24; hour++) {
        setTime(new Date(at.getTime() + hour * 3_600_001));
        for (let copy = 0; copy < (hour === 19 ? 2 : 1); copy++)
          mine.push(
            (
              await store.create(owner, randomUUID(), {
                ...project,
                title: `Owner ${hour}.${copy}`,
              })
            ).contribution,
          );
        await store.create(helper, randomUUID(), {
          ...project,
          title: `Helper ${hour}`,
        });
      }
      const expected = [...mine]
        .sort((a, b) => {
          const [left, right] = [
            `${a.createdAt} ${a.id}`,
            `${b.createdAt} ${b.id}`,
          ];
          return left < right ? 1 : left > right ? -1 : 0;
        })
        .map((row) => row.id);
      const first = await store.listByOwner(owner.voterId, {});
      assert.equal(first.contributions.length, 20);
      assert.ok(first.nextCursor);
      const second = await store.listByOwner(
        owner.voterId,
        listQuery({ cursor: first.nextCursor }),
      );
      assert.equal(second.nextCursor, null);
      assert.deepEqual(
        [...first.contributions, ...second.contributions].map((row) => row.id),
        expected,
      );
      assert.equal(expected.length, 25);
    },
  );
  test(
    `${kind}: private messages survive other writes and are visible only to the organizer`,
    opts,
    async (t) => {
      const { store, other, setTime } = await setup(t, kind);
      const { contribution } = await store.create(owner, randomUUID(), project);
      const { id } = contribution;
      const key = "1234aBcD-eF56-4a78-90bC-def234567890";
      const input = { message: "Private question" };
      const first = await store.sendMessage(helper, id, key, input);
      assert.equal(first.replayed, false);
      assert.deepEqual(
        await other.sendMessage(helper, id, key.toLowerCase(), input),
        {
          id: first.id,
          replayed: true,
        },
      );
      await assert.rejects(
        other.sendMessage(helper, id, key.toUpperCase(), {
          message: "Changed",
        }),
        { message: "idempotency_conflict" },
      );
      // A different sender may reuse the key, and a backwards clock must
      // leave the entries in append order.
      const earlier = new Date(at.getTime() - 1);
      setTime(earlier);
      const second = await other.sendMessage(otherHelper, id, key, {
        message: "Another question",
      });
      assert.equal(second.replayed, false);
      await assert.rejects(store.messages(helper, id), {
        message: "organizer_required",
      });
      await other.update(owner, id, randomUUID(), {
        message: "Public update",
        status: "in_progress",
      });
      assert.deepEqual((await store.messages(owner, id)).messages, [
        { id: first.id, message: input.message, createdAt: at.toISOString() },
        {
          id: second.id,
          message: "Another question",
          createdAt: earlier.toISOString(),
        },
      ]);
      assert.doesNotMatch(
        JSON.stringify(await store.detail(id)),
        /Private question/,
      );
      assert.doesNotMatch(
        JSON.stringify(await store.list({})),
        /Private question/,
      );
    },
  );
  test(
    `${kind}: one sender is capped without filling the contribution for everyone`,
    opts,
    async (t) => {
      const { store } = await setup(t, kind);
      const { contribution } = await store.create(owner, randomUUID(), project);
      let lastParticipationKey = "";
      let lastMessageKey = "";
      for (let i = 0; i < 20; i++) {
        lastParticipationKey = randomUUID();
        lastMessageKey = randomUUID();
        await store.participate(helper, contribution.id, lastParticipationKey, {
          displayName: "Jo",
          kind: "help",
          message: `Help ${i}`,
        });
        await store.sendMessage(helper, contribution.id, lastMessageKey, {
          message: `Question ${i}`,
        });
      }
      assert.equal(
        (
          await store.participate(
            helper,
            contribution.id,
            lastParticipationKey,
            {
              displayName: "Jo",
              kind: "help",
              message: "Help 19",
            },
          )
        ).replayed,
        true,
      );
      assert.equal(
        (
          await store.sendMessage(helper, contribution.id, lastMessageKey, {
            message: "Question 19",
          })
        ).replayed,
        true,
      );
      await assert.rejects(
        store.participate(helper, contribution.id, randomUUID(), {
          displayName: "Jo",
          kind: "help",
          message: "One too many",
        }),
        { message: "sender_limit" },
      );
      await assert.rejects(
        store.sendMessage(helper, contribution.id, randomUUID(), {
          message: "One too many",
        }),
        { message: "sender_limit" },
      );
      await store.participate(otherHelper, contribution.id, randomUUID(), {
        displayName: "Sam",
        kind: "pledge",
        message: "I can still join.",
      });
      await store.sendMessage(otherHelper, contribution.id, randomUUID(), {
        message: "I can still write.",
      });
      assert.equal(
        (await store.detail(contribution.id)).contribution.participations
          .length,
        21,
      );
      assert.equal(
        (await store.messages(owner, contribution.id)).messages.length,
        21,
      );
    },
  );
  test(
    `${kind}: competing senders share the final inbox slot and can retry at capacity`,
    opts,
    async (t) => {
      const { store, other, repository, pool, voters } = await setup(t, kind);
      const {
        contribution: { id },
      } = await store.create(owner, randomUUID(), project);
      await repository.transaction(owner, async (tx) => {
        await tx.lockOwner(id);
        for (let i = 0; i < 499; i++)
          await tx.appendMessage(id, {
            id: randomUUID(),
            message: `Seed ${i}`,
            key: randomUUID(),
            senderId: `seed-${Math.floor(i / 20)}`,
            createdAt: at.toISOString(),
          });
      });
      const attempts = [helper, otherHelper].map((actor, index) => ({
        actor,
        senderStore: index === 0 ? store : other,
        key: randomUUID(),
        input: { message: `Final slot ${index}` },
      }));
      const send = () =>
        Promise.allSettled(
          attempts.map(({ actor, senderStore, key, input }) =>
            senderStore.sendMessage(actor, id, key, input),
          ),
        );

      let results;
      if (pool) {
        results = await atBarrier(
          pool,
          "select id from contribution where id=$1 for update",
          [id],
          2,
          send,
          /^select .* from contribution .* for (?:no key )?update$/,
        );
      } else {
        // Keep the memory transaction queue closed until both sends start.
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const held = (voters as InMemoryVoterStore).exclusive(() => gate);
        let settled = false;
        const pending = send().then((value) => {
          settled = true;
          return value;
        });
        try {
          await new Promise<void>((resolve) => setImmediate(resolve));
          assert.equal(settled, false);
        } finally {
          release();
          await held;
        }
        results = await pending;
      }

      const winner = results.findIndex(
        (result) => result.status === "fulfilled",
      );
      assert.notEqual(winner, -1);
      const accepted = results[winner]!;
      const refused = results[1 - winner]!;
      assert.ok(accepted.status === "fulfilled");
      assert.equal(accepted.value.replayed, false);
      assert.ok(refused.status === "rejected");
      assert.equal(refused.reason.message, "record_full");
      const { actor, senderStore, key, input } = attempts[winner]!;
      assert.deepEqual(await senderStore.sendMessage(actor, id, key, input), {
        id: accepted.value.id,
        replayed: true,
      });
      await assert.rejects(
        senderStore.sendMessage(actor, id, key, {
          message: "Changed at capacity",
        }),
        { message: "idempotency_conflict" },
      );
      const { messages } = await store.messages(owner, id);
      assert.equal(messages.length, 500);
      assert.equal(messages.at(-1)?.id, accepted.value.id);
    },
  );

  test(
    `${kind}: a failed transaction discards its staged inbox append`,
    opts,
    async (t) => {
      const { store, repository } = await setup(t, kind);
      const {
        contribution: { id },
      } = await store.create(owner, randomUUID(), project);
      const input = { message: "Prior message" };
      await store.sendMessage(helper, id, randomUUID(), input);
      const before = await store.messages(owner, id);
      const failed = {
        id: randomUUID(),
        message: "Rolled back",
        key: randomUUID(),
        senderId: helper.voterId,
        createdAt: at.toISOString(),
      };
      await assert.rejects(
        repository.transaction(helper, async (tx) => {
          await tx.lockOwner(id);
          await tx.appendMessage(id, failed);
          assert.deepEqual((await tx.readMessages(id)).at(-1), failed);
          throw new Error("test inbox transaction failure");
        }),
        /test inbox transaction failure/,
      );
      assert.deepEqual(await store.messages(owner, id), before);
      const retried = await store.sendMessage(helper, id, failed.key, {
        message: failed.message,
      });
      assert.equal(retried.replayed, false);
    },
  );
  test(
    `${kind}: concurrent retries save once and replay original results after closure`,
    opts,
    async (t) => {
      const { store, other } = await setup(t, kind);
      const key = randomUUID();
      const created = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          (i % 2 ? store : other).create(owner, key, project),
        ),
      );
      assert.equal(created.filter((r) => !r.replayed).length, 1);
      const id = created[0]!.contribution.id;
      const pkey = randomUUID();
      const body = {
        displayName: "Jo",
        kind: "pledge",
        message: "I pledge $20.",
      };
      await Promise.all([
        store.participate(helper, id, pkey, body),
        other.participate(helper, id, pkey, body),
      ]);
      assert.equal(
        (await store.detail(id)).contribution.participations.length,
        1,
      );
      await assert.rejects(
        store.create(owner, key, { ...project, title: "Different" }),
        { message: "idempotency_conflict" },
      );
      await assert.rejects(store.participate(owner, id, key, body), {
        message: "idempotency_conflict",
      });
      await store.update(owner, id, randomUUID(), {
        message: "Finished",
        status: "completed",
      });
      assert.equal(
        (await other.create(owner, key, project)).contribution.status,
        "open",
      );
    },
  );
  test(
    `${kind}: quota is atomic and revoked sessions cannot mutate or replay`,
    opts,
    async (t) => {
      const { store, other, voters, setTime } = await setup(t, kind);
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, (_, i) =>
          (i % 2 ? store : other).create(owner, randomUUID(), project),
        ),
      );
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 5);
      for (const r of results)
        if (r.status === "rejected")
          assert.equal(r.reason.code, "posting_limit");
      setTime(new Date(at.getTime() + 3600000));
      const key = randomUUID();
      const result = await store.create(owner, key, project);
      await voters.advanceSessionGeneration(owner.voterId);
      await assert.rejects(store.create(owner, key, project), {
        message: "signed_out",
      });
      await assert.rejects(
        store.update(owner, result.contribution.id, randomUUID(), {
          message: "Done",
          status: "completed",
        }),
        { message: "signed_out" },
      );
    },
  );
  test(
    `${kind}: missing polls and insufficient commercial savings cannot publish`,
    opts,
    async (t) => {
      const { store } = await setup(t, kind);
      await assert.rejects(
        store.create(owner, randomUUID(), { ...project, pollId: "absent" }),
        { message: "poll_not_found" },
      );
      await assert.rejects(
        store.create(owner, randomUUID(), {
          ...project,
          kind: "group_buy",
          commercial: { ...commercial, offeredPriceMinor: 8001 },
        }),
        { message: "bad_request" },
      );
      const result = await store.create(owner, randomUUID(), {
        ...project,
        kind: "group_buy",
        commercial,
        fund: { name: "Community Fund", percentage: 5 },
      });
      assert.equal(result.contribution.fund?.percentage, 5);
      assert.equal((await store.list({})).contributions.length, 1);
    },
  );
  test(
    `${kind}: cursor pagination gives stable complete traversal with tied timestamps`,
    opts,
    async (t) => {
      const { store, setTime } = await setup(t, kind);
      const ids = new Set<string>();
      for (let i = 0; i < 23; i++) {
        setTime(new Date(at.getTime() + Math.floor(i / 5) * 3600000));
        ids.add(
          (await store.create(owner, randomUUID(), project)).contribution.id,
        );
      }
      const first = await store.list({});
      assert.equal(first.contributions.length, 20);
      assert.ok(first.nextCursor);
      const second = await store.list(listQuery({ cursor: first.nextCursor }));
      assert.equal(second.contributions.length, 3);
      assert.equal(second.nextCursor, null);
      assert.deepEqual(
        new Set(
          [...first.contributions, ...second.contributions].map((r) => r.id),
        ),
        ids,
      );
    },
  );
}
test("memory contribution publications use configured community labels", async () => {
  const voters = new InMemoryVoterStore();
  const votes = new InMemoryVotingStore();
  const member = { voterId: "campus-member", sessionGeneration: 0 };
  await voters.create(
    {
      id: member.voterId,
      community: "campus",
      assurance: "email",
      claimedAt: at,
      proofEmailsOptIn: false,
    },
    { kind: "email", value: "campus@example.test", verifiedAt: at },
  );
  const store = new InMemoryContributionsStore(voters, votes, {
    clock: () => at,
    communityLabels: new Map([["campus", "Campus"]]),
  });
  assert.deepEqual(
    (await store.create(member, randomUUID(), project)).contribution.community,
    { id: "campus", label: "Campus" },
  );
});

test(
  "postgres keeps contributions from two different senders that overlap on one row",
  { skip: databaseSkip },
  async (t) => {
    const { store, other, pool } = await setup(t, "postgres");
    const { contribution } = await store.create(owner, randomUUID(), project);
    const barrier = await pool!.connect();
    try {
      await barrier.query("begin");
      await barrier.query(
        "select id from contribution where id=$1 for update",
        [contribution.id],
      );
      const pid = (
        await barrier.query<{ pid: number }>("select pg_backend_pid() as pid")
      ).rows[0]!.pid;
      const writes = Promise.all([
        store.participate(helper, contribution.id, randomUUID(), {
          displayName: "Jo",
          kind: "help",
          message: "First helper",
        }),
        other.participate(otherHelper, contribution.id, randomUUID(), {
          displayName: "Sam",
          kind: "help",
          message: "Second helper",
        }),
      ]);
      const deadline = Date.now() + 5_000;
      while (true) {
        const waiting = (
          await pool!.query<{ count: number }>(
            "with recursive blocked(pid) as (select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid)) union select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))) select count(*)::int as count from blocked",
            [pid],
          )
        ).rows[0]?.count;
        if ((waiting ?? 0) >= 2) break;
        if (Date.now() > deadline)
          throw new Error(
            "contribution writes did not reach the row-lock barrier",
          );
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await barrier.query("commit");
      await writes;
    } finally {
      await barrier.query("rollback");
      barrier.release();
    }
    assert.deepEqual(
      new Set(
        (await store.detail(contribution.id)).contribution.participations.map(
          (entry) => entry.message,
        ),
      ),
      new Set(["First helper", "Second helper"]),
    );
  },
);
test(
  "postgres locks the sender account before the contribution when sending a private message",
  { skip: databaseSkip },
  async (t) => {
    const { store, pool } = await setup(t, "postgres");
    const {
      contribution: { id },
    } = await store.create(owner, randomUUID(), project);
    const sent = await atBarrier(
      pool!,
      "select id from voter where id=$1 for update",
      [helper.voterId],
      1,
      () => store.sendMessage(helper, id, randomUUID(), { message: "Private" }),
      /^select .* from voter .* for (?:no key )?update$/,
      async () => {
        const locked = await pool!.query(
          "select id from contribution where id=$1 for update nowait",
          [id],
        );
        assert.equal(locked.rowCount, 1);
      },
    );
    assert.equal(sent.replayed, false);
  },
);
test("input rejects unsafe links, invalid Unicode and invalid cursors", () => {
  for (const data of [
    { ...project, kind: "offer", fund: { name: "Fund", percentage: 5 } },
    { ...project, commercial },
    { ...project, fund: { name: "Fund", percentage: 5 } },
    { ...project, title: "\ud800" },
    { ...project, unknown: true },
    {
      ...project,
      kind: "offer",
      commercial: { ...commercial, referenceUrl: "javascript:alert(1)" },
    },
    {
      ...project,
      kind: "offer",
      commercial: {
        ...commercial,
        referenceUrl: "https://user:password@example.test",
      },
    },
    {
      ...project,
      kind: "offer",
      commercial: { ...commercial, offeredPriceMinor: -1 },
    },
    {
      ...project,
      kind: "offer",
      commercial: { ...commercial, currency: "JPY" },
    },
  ])
    assert.throws(() => parse(creationSchema, data), {
      message: "bad_request",
    });
  assert.throws(() => listQuery({ cursor: "garbage" }), {
    message: "bad_request",
  });
  assert.throws(() => listQuery({ limit: "500" }), { message: "bad_request" });
});
test(
  "postgres public updates and private sends write only their own columns",
  { skip: databaseSkip },
  async (t) => {
    const { store, pool } = await setup(t, "postgres");
    const {
      contribution: { id },
    } = await store.create(owner, randomUUID(), project);
    await pool!.query(`
      create table contribution_write (column_name text);
      create function record_contribution_write() returns trigger language plpgsql as $$
      begin
        insert into contribution_write values (TG_ARGV[0]);
        return new;
      end $$;
      create trigger write_private after update of private_messages on contribution
        for each row execute function record_contribution_write('private_messages');
      create trigger write_public after update of public_record on contribution
        for each row execute function record_contribution_write('public_record');
    `);

    await store.sendMessage(helper, id, randomUUID(), { message: "Private" });
    const sent = await pool!.query(
      "delete from contribution_write returning column_name",
    );
    await store.update(owner, id, randomUUID(), {
      message: "Public",
      status: "in_progress",
    });
    const updated = await pool!.query(
      "select column_name from contribution_write",
    );
    assert.deepEqual(
      [sent, updated].map(({ rows }) => rows.map((row) => row.column_name)),
      [["private_messages"], ["public_record"]],
    );
  },
);
test(
  "postgres rolls back publication if replay persistence fails",
  { skip: databaseSkip },
  async (t) => {
    const { store, pool } = await setup(t, "postgres");
    await pool!.query(
      "create function reject_contribution_replay() returns trigger language plpgsql as $$ begin raise exception 'test replay failure'; end $$; create trigger reject_replay before insert on contribution_replay for each row execute function reject_contribution_replay()",
    );
    await assert.rejects(
      store.create(owner, randomUUID(), project),
      /test replay failure/,
    );
    assert.equal((await store.list({})).contributions.length, 0);
  },
);
