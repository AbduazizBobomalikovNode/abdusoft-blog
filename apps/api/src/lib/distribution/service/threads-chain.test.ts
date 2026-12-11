import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { migrateTestDb } from "../../../test/migrate-test-db.js";

vi.hoisted(() => {
  process.env.DISTRIBUTION_ENABLED = "true";
  process.env.API_ORIGIN = "https://api.example.test";
  process.env.WEB_ORIGIN = "https://blog.example.test";
});

/** Threads: runner tomoni (zanjir, media resume, processing, tiklash, muzlatish). Provayder `publish`i soxtalashtirilgan (3-faza, 4-bosqich); tarmoq yo'q. */

let runner: typeof import("./runner.js");
let actions: typeof import("./actions.js");
let env: typeof import("./env.js");
let images: typeof import("./images.js");
let fx: typeof import("./fixtures.js");
let sup: typeof import("./test-support.js");
let store: typeof import("../../media/store.js");
let errors: typeof import("../errors.js");
let db: typeof import("../../../db/index.js").db;
let s: typeof import("../../../db/schema.js");
const T0 = Date.parse("2026-11-26T10:00:00Z");
let nowMs = T0;
const now = () => new Date(nowMs);
const A = () => fx.ADMIN_ACTOR;
const rowOf = async (id: string) => (await db.select().from(s.distributions).where(eq(s.distributions.id, id)))[0]!;
const CHAIN_TEXT = "Birinchi post\n---\nIkkinchi post\n---\nUchinchi post";
const CHAIN = { thread: { enabled: true, numbering: false } };

type Publish = import("../types.js").DistributionProvider["publish"];
type PublishInput = import("../types.js").PublishInput;
let publish: ReturnType<typeof vi.spyOn>;
let inputs: PublishInput[];
/** Soxta provayder: har chaqiruvda kiruvchi `input` yig'iladi; `impl` natijani/xatoni belgilaydi. */
function fakePublish(impl: (input: PublishInput) => Promise<{ externalId: string; url: string | null; threadIds?: string[] }> | { externalId: string; url: string | null; threadIds?: string[] }) {
  publish.mockImplementation((async (_ctx: unknown, input: PublishInput) => {
    inputs.push(input);
    return impl(input);
  }) as Publish);
}
const okAll = (input: PublishInput) => {
  const ids = input.thread ? input.thread.parts.map((_, i) => input.thread!.posted[i] ?? `th-${i + 1}`) : ["th-1"];
  return { externalId: ids[0]!, url: "https://www.threads.com/@owner/post/th-1", ...(input.thread ? { threadIds: ids } : {}) };
};

beforeAll(async () => {
  await migrateTestDb();
  runner = await import("./runner.js");
  actions = await import("./actions.js");
  env = await import("./env.js");
  images = await import("./images.js");
  fx = await import("./fixtures.js");
  sup = await import("./test-support.js");
  store = await import("../../media/store.js");
  errors = await import("../errors.js");
  ({ db } = await import("../../../db/index.js"));
  s = await import("../../../db/schema.js");
  env.setDistributionClock(now);
  env.setDistributionSleep(async () => undefined);
  images.setSocialImageLoader((url) => sup.fakePreparedImage(url));
});
afterAll(async () => {
  for (const i of await db.select().from(s.distributionImages)) await store.deleteStoredFile(i.storageKey);
  env.setDistributionClock(null);
  images.setSocialImageLoader(null);
});
beforeEach(async () => {
  nowMs = T0;
  inputs = [];
  for (const i of await db.select().from(s.distributionImages)) await store.deleteStoredFile(i.storageKey);
  await fx.clearAll();
  await fx.insertAccount("threads", now(), { scopes: ["threads_basic", "threads_content_publish", "threads_manage_replies"] });
  publish = vi.spyOn(env.getProvider("threads"), "publish");
  fakePublish(okAll);
});
afterEach(() => publish.mockRestore());

async function queue(over: Parameters<typeof actions.sendNow>[3] = { text: CHAIN_TEXT, options: CHAIN }) {
  const post = await fx.insertPost();
  const r = await actions.sendNow(A(), post.id, "threads", over);
  if (!r.ok) throw new Error(r.error.message);
  return r.data.id;
}
const processing = (partial: Record<string, string>) => new errors.DistributionError({ kind: "processing", step: "poll", partial, message: "IN_PROGRESS" });

describe("Threads variant path passes `thread`", () => {
  it("a 3-part chain: parts/links/posted are passed; sent with threadIds", async () => {
    const id = await queue();
    expect(await runner.runDistribution(id, now())).toBe("sent");
    const t = inputs[0]!.thread!;
    expect(t.parts).toEqual(["Birinchi post", "Ikkinchi post", "Uchinchi post"]);
    expect(t.links).toHaveLength(3);
    expect(t.posted).toEqual([]);
    expect(await rowOf(id)).toMatchObject({ status: "sent", threadIds: ["th-1", "th-2", "th-3"], step: null, partial: null });
  });

  it("a single-part variant (no chain) still passes `thread` with links (reply/attachment link)", async () => {
    const id = await queue({ presetKey: "short-link" });
    expect(await runner.runDistribution(id, now())).toBe("sent");
    const t = inputs[0]!.thread!;
    expect(t.parts).toHaveLength(1);
    expect(t.links).toHaveLength(1);
    expect(t.links![0]).toMatch(/^https:\/\/blog\.example\.test\//);
  });

  it("topicTag from the plan is passed to the provider", async () => {
    const post = await fx.insertPost();
    const slug = `tt-${Math.random().toString(36).slice(2, 8)}`;
    const [tag] = await db.insert(s.tags).values({ slug, name: "Node" }).returning();
    await db.insert(s.postTags).values({ postId: post.id, tagId: tag!.id });
    const r = await actions.sendNow(A(), post.id, "threads", { presetKey: "short-link", options: { hashtags: { max: 1 } } });
    if (!r.ok) throw new Error(r.error.message);
    expect(await runner.runDistribution(r.data.id, now())).toBe("sent");
    expect(inputs[0]!.thread!.topicTag).toBe("Node");
    await db.delete(s.tags).where(eq(s.tags.id, tag!.id));
  });

  it("a legacy Threads row (no options) gets NO thread", async () => {
    const post = await fx.insertPost();
    const [row] = await db.insert(s.distributions).values({ postId: post.id, provider: "threads", status: "scheduled", scheduledAt: now(), renderedText: "Eski matn", accountExternalId: "T1" }).returning();
    expect(await runner.runDistribution(row!.id, now())).toBe("sent");
    expect(inputs[0]!.thread).toBeUndefined();
  });

  it("posted ids longer than the parts -> validation_rejected (failed), provider not called", async () => {
    const id = await queue();
    await db.update(s.distributions).set({ threadIds: ["a", "b", "c", "d"] }).where(eq(s.distributions.id, id));
    expect(await runner.runDistribution(id, now())).toBe("failed");
    expect(inputs).toHaveLength(0);
    expect(await rowOf(id)).toMatchObject({ status: "failed", lastErrorKind: "validation_rejected" });
  });
});

describe("thread.onProgress", () => {
  it("writes threadIds, clears step/partial and keeps updatedAt (claim marker)", async () => {
    const id = await queue();
    let mid: Awaited<ReturnType<typeof rowOf>> | undefined;
    let afterContainer: Awaited<ReturnType<typeof rowOf>> | undefined;
    fakePublish(async (input) => {
      await input.onProgress!("container", { containerId: "C1", containerCreatedAt: now().toISOString(), contentKey: "k1" });
      afterContainer = await rowOf(id);
      await input.thread!.onProgress!(["th-1"]);
      mid = await rowOf(id);
      return okAll(input);
    });
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(afterContainer).toMatchObject({ step: "container", partial: { containerId: "C1", contentKey: "k1" } });
    expect(mid).toMatchObject({ status: "sending", threadIds: ["th-1"], step: null, partial: null });
    expect(mid!.updatedAt.getTime()).toBe(afterContainer!.updatedAt.getTime());
    expect(mid!.updatedAt.getTime()).toBe(T0);
  });

  it("a stale attempt cannot write progress (updatedAt marker changed) -> the write throws", async () => {
    const id = await queue();
    let thrown: unknown;
    fakePublish(async (input) => {
      await db.update(s.distributions).set({ updatedAt: new Date(T0 + 5_000) }).where(eq(s.distributions.id, id));
      try {
        await input.thread!.onProgress!(["th-1"]);
      } catch (e) {
        thrown = e;
      }
      return okAll(input);
    });
    await runner.runDistribution(id, now());
    expect(String((thrown as Error).message)).toContain("progressi saqlanmadi");
  });
});

describe("processing (Threads container)", () => {
  it("IN_PROGRESS reschedules without consuming an attempt; after 30 minutes -> failed with the Threads message", async () => {
    const id = await queue();
    const created = now().toISOString();
    fakePublish(async () => {
      throw processing({ containerId: "C1", containerCreatedAt: created, contentKey: "k1" });
    });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect(await rowOf(id)).toMatchObject({ status: "scheduled", attempts: 0, step: "poll", partial: { containerId: "C1" } });
    nowMs += 31 * 60_000;
    expect(await runner.runDistribution(id, now())).toBe("failed");
    const row = await rowOf(id);
    expect(row.lastErrorMessage).toBe(runner.processingDeadlineMessage("Threads"));
    expect(row.lastErrorMessage).toContain("Threads konteyneri");
  });

  it("the saved container and step reach the provider on the next attempt (resume + resumeStep)", async () => {
    const id = await queue();
    fakePublish(async () => {
      throw processing({ containerId: "C1", containerCreatedAt: now().toISOString(), contentKey: "k1" });
    });
    await runner.runDistribution(id, now());
    nowMs += 61_000;
    fakePublish(okAll);
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(inputs[1]).toMatchObject({ resume: { containerId: "C1", contentKey: "k1" }, resumeStep: "poll" });
  });
});

describe("holding a saved container when the re-plan fails (Threads)", () => {
  const LONG = "x".repeat(600);
  const insertRow = async (partial: Record<string, string>, over: Partial<typeof s.distributions.$inferInsert> = {}) => {
    const post = await fx.insertPost();
    const [row] = await db.insert(s.distributions).values({ postId: post.id, provider: "threads", status: "scheduled", scheduledAt: now(), renderedText: LONG, accountExternalId: "T1", partial, step: "poll", ...over }).returning();
    return row!.id;
  };
  it("a legacy row (containerId only, no contentKey) fails with the real check error instead of the container-hold message", async () => {
    const id = await insertRow({ containerId: "C1" });
    expect(await runner.runDistribution(id, now())).toBe("failed");
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "failed", lastErrorKind: "validation_rejected" });
    expect(row.lastErrorMessage).toContain("Tekshiruv o'tmadi");
    expect(inputs).toHaveLength(0);
  });
  it("a TEXT chain part (contentKey, no children, no video) is not held either", async () => {
    const id = await insertRow({ containerId: "C1", containerCreatedAt: now().toISOString(), contentKey: "k1" });
    expect(await runner.runDistribution(id, now())).toBe("failed");
    expect(await rowOf(id)).toMatchObject({ status: "failed", lastErrorKind: "validation_rejected" });
  });
  it("a carousel container (childIds + contentKey) is still held while the check fails", async () => {
    const id = await insertRow({ containerId: "C1", childIds: "11,12", containerCreatedAt: now().toISOString(), contentKey: "k1" });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    expect(await rowOf(id)).toMatchObject({ status: "scheduled", partial: { containerId: "C1" } });
  });
});

describe("recovery of an interrupted chain", () => {
  const stale = (over: Partial<typeof s.distributions.$inferInsert>) => async () => {
    const post = await fx.insertPost();
    const [row] = await db.insert(s.distributions).values({ postId: post.id, provider: "threads", status: "sending", updatedAt: new Date(T0 - 25 * 60_000), ...over }).returning();
    return row!.id;
  };
  it("step container + contentKey -> scheduled (partial kept, threadIds kept)", async () => {
    const id = await stale({ step: "container", partial: { containerId: "C2", contentKey: "k2" }, threadIds: ["th-1"] })();
    expect(await runner.recoverInterruptedDistributions(now())).toBe(1);
    expect(await rowOf(id)).toMatchObject({ status: "scheduled", step: "container", partial: { containerId: "C2" }, threadIds: ["th-1"] });
  });
  it("step publish -> needs_checking", async () => {
    const id = await stale({ step: "publish", partial: { containerId: "C2", contentKey: "k2" } })();
    expect(await runner.recoverInterruptedDistributions(now())).toBe(1);
    expect(await rowOf(id)).toMatchObject({ status: "needs_checking", lastErrorKind: "outcome_unknown" });
  });
  it("an old row without contentKey -> needs_checking", async () => {
    const id = await stale({ step: "container", partial: { containerId: "9001" } })();
    expect(await runner.recoverInterruptedDistributions(now())).toBe(1);
    expect(await rowOf(id)).toMatchObject({ status: "needs_checking" });
  });
});

describe("a partially posted chain is frozen and continues from the next part", () => {
  it("part 1 posted, part 2 transient -> text/options/preset frozen; retry passes posted=[th-1] and finishes", async () => {
    const id = await queue();
    fakePublish(async (input) => {
      await input.thread!.onProgress!(["th-1"]);
      throw new errors.DistributionError({ kind: "transient", message: "vaqtinchalik" });
    });
    expect(await runner.runDistribution(id, now())).toBe("retry");
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "scheduled", threadIds: ["th-1"] });

    const post = row.postId;
    const frozen = (r: Awaited<ReturnType<typeof actions.saveDraft>>) => expect(r).toMatchObject({ ok: false, error: { message: actions.THREAD_FROZEN_MESSAGE } });
    frozen(await actions.saveDraft(A(), post, "threads", { text: "Boshqa matn" }));
    frozen(await actions.saveDraft(A(), post, "threads", { options: { thread: { enabled: false, numbering: false } } }));
    frozen(await actions.saveDraft(A(), post, "threads", { presetKey: "short-link" }));

    nowMs += 120_000;
    fakePublish(okAll);
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(inputs.at(-1)!.thread).toMatchObject({ parts: ["Birinchi post", "Ikkinchi post", "Uchinchi post"], posted: ["th-1"] });
    expect(await rowOf(id)).toMatchObject({ status: "sent", threadIds: ["th-1", "th-2", "th-3"] });
  });

  it("failed (not scheduled) after a partial chain: owner retry keeps the frozen text and continues", async () => {
    const id = await queue();
    fakePublish(async (input) => {
      await input.thread!.onProgress!(["th-1", "th-2"]);
      throw new errors.DistributionError({ kind: "validation_rejected", message: "rad" });
    });
    expect(await runner.runDistribution(id, now())).toBe("failed");
    const r = await actions.retry(A(), id);
    if (!r.ok) throw new Error(r.error.message);
    fakePublish(okAll);
    expect(await runner.runDistribution(id, now())).toBe("sent");
    expect(inputs.at(-1)!.thread!.posted).toEqual(["th-1", "th-2"]);
    expect(await rowOf(id)).toMatchObject({ status: "sent", threadIds: ["th-1", "th-2", "th-3"] });
  });
});
