/**
 * End to end, in test mode: stories -> shortlist on Telegram -> pick -> research -> draft -> images
 * -> review card -> "Approve and post now" on Telegram -> publish (dry run) -> report.
 * Real modules and the real job handlers; only the model providers, Telegram and the network are fake.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getSettings, updateSetting } from "./lib/settings.js";
import { resetTestDb } from "./test/db.js";
import { closeDb, getDb, schema } from "./db/client.js";
import { configureProviders } from "./providers/registry.js";
import { fakeProviders } from "./providers/fake.js";
import type { LLMRequest } from "./providers/types.js";
import { JOBS, testEnqueued, type JobName } from "./jobs/queue.js";
import { handlers } from "./jobs/workers.js";
import { setTelegramApi, type TgApi } from "./telegram/transport.js";
import { handleUpdate } from "./telegram/handlers.js";
import { setNotifier } from "./pipeline/publish.js";
import { publishNotice } from "./telegram/messages.js";
import { approvePost, revokeApprovals } from "./pipeline/approve.js";
import { currentPublications, isCancelled } from "./pipeline/cancelled.js";
import { setPaused } from "./api/runtime.js";
import { setStoryImageFetch } from "./pipeline/story-images.js";

const CHAT = "4242";
const SRC = "https://example.com/source";

type Req = LLMRequest & { model: string };

function respond(req: Req): string {
  const step = req.system.match(/^Task: ([a-z ]+?)[.:]/)?.[1] ?? req.purpose;
  if (req.purpose === "score") {
    const ids = [...req.messages.map((m) => m.content).join("\n").matchAll(/"id":\s*(\d+)|id[=: ]+(\d+)/g)].map((m) => Number(m[1] ?? m[2]));
    return JSON.stringify({ stories: [...new Set(ids)].map((id, i) => ({ id, score: 90 - i * 5, reason: "Fits your agents work.", angle: "What I saw running it on my home server.", topicTags: ["agents"] })) });
  }
  if (req.purpose === "image_prompt") return "Abstract layered rings over a dark field, one mint light source.";
  switch (step) {
    case "research brief":
      return JSON.stringify({ brief: "A local 32B model handles agent tool calls well.", facts: [{ claim: "The model fits on one 24 GB GPU at 4-bit.", sourceUrl: SRC }] });
    case "angle":
      return '{"angle": "I ran my own agents on it for a week."}';
    case "outline":
      return JSON.stringify({ title: "Local agents on one GPU", sections: [{ heading: "Setup", point: "One 3090" }] });
    case "article draft":
    case "revise":
      return JSON.stringify({
        title: "I ran my agents on one 24 GB GPU",
        bodyMd: `It fits on one card at 4-bit, per [the notes](${SRC}).\n\n## Setup\n\nOne 3090 in a home server.`,
        seoDescription: "A week of running real agents on a local 32B model.",
        tags: ["agents", "homelab"],
      });
    case "critic":
      return JSON.stringify({ checks: { unsupported_claims: { score: 90, notes: [] }, voice: { score: 88, notes: [] }, hook: { score: 80, notes: [] }, structure: { score: 85, notes: [] }, rules: { score: 100, notes: [] } }, hardFailures: [] });
    case "linkedin post":
      return JSON.stringify({ body: "I ran my agents on one GPU for a week.\n\nHere is what held up.", firstComment: "Full write-up:", hashtags: ["agents", "homelab"] });
    case "x post":
      return JSON.stringify({ posts: ["I ran my agents on one 24 GB GPU for a week. Notes inside."] });
    case "threads post":
      return JSON.stringify({ body: "Ran my agents on one GPU at home for a week. Notes here." });
    case "instagram post":
      return JSON.stringify({ caption: "One GPU, nine agents. Link in bio.", hashtags: ["agents", "homelab"], carousel: [1, 2, 3, 4, 5].map((i) => ({ heading: `Point ${i}`, body: `Detail ${i}` })) });
    default:
      return "{}";
  }
}

/** Telegram stand-in that records what the bot sends. */
function fakeTelegram() {
  let next = 100;
  const sent: { id: number; text: string; buttons: string[] }[] = [];
  const flat = (o?: { buttons?: { text: string; data?: string }[][] }) => (o?.buttons ?? []).flat().map((b) => ("data" in b && b.data ? b.data : b.text));
  const api: TgApi = {
    async sendMessage(_c, text, opts) {
      sent.push({ id: ++next, text, buttons: flat(opts as never) });
      return next;
    },
    async sendPhoto(_c, _p, caption, opts) {
      sent.push({ id: ++next, text: caption, buttons: flat(opts as never) });
      return next;
    },
    async deleteMessage() {},
    async editText() {},
    async editButtons() {},
    async answerCallback() {},
  };
  return { api, sent };
}

/** Run queued jobs the way pg-boss would, in order, until the queue is empty. */
async function drain(skip: JobName[] = []): Promise<JobName[]> {
  const ran: JobName[] = [];
  for (let guard = 0; testEnqueued.length > 0 && guard < 200; guard++) {
    const job = testEnqueued.shift()!;
    if (skip.includes(job.name)) continue;
    if (job.name === JOBS.publishVariant) {
      // Pretend the scheduled time has come.
      const id = (job.data as { publicationId: number }).publicationId;
      await getDb().update(schema.publications).set({ runAt: new Date() }).where(eq(schema.publications.id, id));
    }
    ran.push(job.name);
    await handlers[job.name](job.data);
  }
  return ran;
}

/** Stories in, one tapped from the Telegram shortlist, drafted and waiting for review. */
async function postInReview() {
  const { providers } = fakeProviders(respond);
  // The fake letter-count embeddings call every English headline "similar"; use title matching instead.
  configureProviders({ ...providers, embed: undefined });
  // Shortlisted stories look up a card picture on their pages; in this test those pages have none.
  setStoryImageFetch(async () => new Response("", { status: 404 }));
  const tg = fakeTelegram();
  setTelegramApi(tg.api, CHAT);
  setNotifier(publishNotice);
  const db = getDb();
  // This flow covers art made while drafting; the default (art on approve) has its own tests.
  await updateSetting("writing", { ...(await getSettings()).writing, art: "draft" });

  // Two outlets cover the same news, one covers something else.
  const [src] = await db.insert(schema.sources).values({ kind: "rss", name: "Test feed", url: "https://feed.example.com/rss" }).returning();
  const now = new Date();
  await db.insert(schema.items).values([
    { sourceId: src!.id, url: "https://a.example.com/32b", canonicalUrl: "https://a.example.com/32b", title: "Open 32B coding model runs agents on a single 24 GB GPU", summary: "New open weights model.", publishedAt: now },
    { sourceId: src!.id, url: "https://b.example.com/32b", canonicalUrl: "https://b.example.com/32b", title: "Open 32B coding model runs agents on single 24 GB GPU", summary: "Benchmarks.", publishedAt: now },
    { sourceId: src!.id, url: "https://c.example.com/flowkit", canonicalUrl: "https://c.example.com/flowkit", title: "flowkit ships native agent nodes", summary: "MCP tools.", publishedAt: now },
  ]);

  // Cluster, score, shortlist.
  testEnqueued.push({ name: JOBS.clusterNew, data: {} });
  await drain();
  testEnqueued.push({ name: JOBS.pickDaily, data: {} });
  await drain([JOBS.pickAutoConfirm]);

  const stories = await db.select().from(schema.stories);
  expect(stories).toHaveLength(2);
  const shortlistMsg = tg.sent.find((m) => m.buttons.some((b) => b.startsWith("pk:")));
  expect(shortlistMsg, "shortlist sent to Telegram").toBeDefined();

  // Tap "Pick 1".
  const pick = shortlistMsg!.buttons.find((b) => b.startsWith("pk:"))!;
  await handleUpdate({ chatId: CHAT, callback: { id: "cb1", data: pick, messageId: shortlistMsg!.id } });
  const ran = await drain();
  expect(ran).toEqual(expect.arrayContaining([JOBS.researchStory, JOBS.draftPost, JOBS.reviewSend]));

  const [post] = await db.select().from(schema.posts);
  expect(post!.status).toBe("in_review");
  expect(post!.bodyMd).not.toMatch(/—/);
  const variants = await db.select().from(schema.variants).where(eq(schema.variants.postId, post!.id));
  expect(variants.map((v) => v.platform).sort()).toEqual(["blog", "instagram", "linkedin", "threads", "x"]);
  const assets = await db.select().from(schema.assets).where(eq(schema.assets.postId, post!.id));
  expect(assets.some((a) => a.kind === "banner")).toBe(true);
  expect(assets.filter((a) => a.kind === "carousel").every((a) => a.mime === "image/jpeg")).toBe(true);

  return { tg, post: post!, db };
}

describe("end to end in test mode", () => {
  const fetchSpy = vi.fn(async () => {
    throw new Error("no network in this test");
  });

  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeDb();
  });

  it("goes from stories to a dry-run publish report with two taps", async () => {
    const { tg, post, db } = await postInReview();

    // The review card offers "post now" behind Schedule; tap it.
    const card = tg.sent.find((m) => m.buttons.includes(`ap:${post!.id}`));
    expect(card, "review card with Approve").toBeDefined();
    expect(post!.reviewMessageIds).toContain(card!.id);
    // A button on an older message is refused.
    await handleUpdate({ chatId: CHAT, callback: { id: "cb0", data: `sn:${post!.id}`, messageId: 1 } });
    expect(await db.select().from(schema.approvals)).toHaveLength(0);
    await handleUpdate({ chatId: CHAT, callback: { id: "cb2", data: `sn:${post!.id}`, messageId: card!.id } });
    const approvals = await db.select().from(schema.approvals).where(eq(schema.approvals.postId, post!.id));
    expect(approvals.length).toBeGreaterThan(0);

    await drain();
    const pubs = await db.select().from(schema.publications).where(eq(schema.publications.postId, post!.id));
    expect(pubs.map((p) => p.platform).sort()).toEqual(["blog", "instagram", "linkedin", "threads", "x"]);
    for (const p of pubs) {
      expect(p.status, `${p.platform}: ${p.error}`).toBe("published");
      expect(p.dryRun).toBe(true);
      expect(p.url).toMatch(/^dry-run:\/\//);
    }
    const [after] = await db.select().from(schema.posts).where(eq(schema.posts.id, post!.id));
    expect(after!.status).toBe("published");
    expect(tg.sent.some((m) => /report/i.test(m.text) || /published|posted/i.test(m.text))).toBe(true);

    // Nothing touched the network.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("re-approving after a revoke reports a clean dry run, and a pause holds publishing until resumed", async () => {
    const { tg, post, db } = await postInReview();
    // Approve on the web, then take the approval back before anything runs.
    await approvePost(post.id, { via: "web" });
    await revokeApprovals(post.id, "test");
    const cancelled = await db.select().from(schema.publications).where(eq(schema.publications.postId, post.id));
    expect(cancelled.every((p) => isCancelled(p))).toBe(true);
    // The jobs queued by the first approval find nothing to do and send no report.
    tg.sent.length = 0;
    await drain();
    expect(tg.sent.some((m) => /report/i.test(m.text))).toBe(false);

    // The owner edits the article, so the blog gets a new publication row on the next approval.
    await db.update(schema.posts).set({ bodyMd: `${post.bodyMd}\n\nOne more line.` }).where(eq(schema.posts.id, post.id));

    // Pause, then approve again: the jobs hold themselves an hour and nothing is claimed.
    await setPaused(true, "web");
    await approvePost(post.id, { via: "web" });
    const held = testEnqueued.filter((j) => j.name === JOBS.publishVariant).length;
    expect(held).toBeGreaterThan(0);
    for (const job of testEnqueued.splice(0)) await handlers[job.name](job.data);
    const waiting = (await db.select().from(schema.publications).where(eq(schema.publications.postId, post.id))).filter((p) => !isCancelled(p));
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((p) => p.status === "pending" && p.attempts === 0)).toBe(true);
    const reheld = testEnqueued.filter((j) => j.name === JOBS.publishVariant);
    expect(reheld).toHaveLength(held);
    // Each waiting copy is keyed to its publication, so a post approved twice doesn't wait twice.
    expect(reheld.every((j) => j.opts?.singletonKey === `held:${JOBS.publishVariant}:${(j.data as { publicationId: number }).publicationId}`)).toBe(true);

    // A held job whose publication was cancelled or deleted ends instead of waiting another hour.
    testEnqueued.length = 0;
    await handlers[JOBS.publishVariant]({ publicationId: cancelled[0]!.id });
    await handlers[JOBS.publishVariant]({ publicationId: 999_999 });
    expect(testEnqueued).toHaveLength(0);
    for (const j of reheld) testEnqueued.push(j);

    // Resume: the held jobs run, everything goes out as a dry run, and the report shows no failure.
    await setPaused(false, "web");
    await drain();
    const pubs = await db.select().from(schema.publications).where(eq(schema.publications.postId, post.id));
    expect(pubs.filter((p) => p.platform === "blog")).toHaveLength(2);
    const current = currentPublications(pubs);
    expect(current.map((p) => p.platform).sort()).toEqual(["blog", "instagram", "linkedin", "threads", "x"]);
    for (const p of current) expect(p.status, `${p.platform}: ${p.error}`).toBe("published");
    const report = tg.sent.filter((m) => /report/i.test(m.text)).pop();
    expect(report, "publish report").toBeDefined();
    expect(report!.text).not.toMatch(/failed|cancelled/i);
    expect(report!.buttons.some((b) => b.startsWith("rt:"))).toBe(false);
  });
});
