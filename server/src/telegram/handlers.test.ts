import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

vi.mock("../pipeline/approve.js", () => ({
  approvePost: vi.fn(async () => ({ scheduled: [{ platform: "linkedin", runAt: new Date("2026-12-16T05:30:00Z") }] })),
  revokeApprovals: vi.fn(async () => undefined),
  setSchedule: vi.fn(async () => undefined),
  newsletterHash: vi.fn(() => "newsletter-hash"),
  ApprovalBlockedError: class ApprovalBlockedError extends Error {},
}));
vi.mock("../pipeline/pick.js", () => ({
  pickStory: vi.fn(async () => 55),
  skipStory: vi.fn(async () => undefined),
  createManualPost: vi.fn(async () => 77),
}));
vi.mock("../pipeline/publish.js", async () => {
  const { getDb, schema } = await import("../db/client.js");
  const { eq } = await import("drizzle-orm");
  const { enqueue } = await import("../jobs/queue.js");
  return {
    retryPublication: vi.fn(async (id: number) => {
      await getDb().update(schema.publications).set({ status: "pending", error: null }).where(eq(schema.publications.id, id));
      await enqueue("publish.variant", { publicationId: id }, { retryLimit: 0 });
    }),
    retryBlocker: vi.fn(async () => null),
    markFailReason: vi.fn(async () => undefined),
    NEWSLETTER_SENDING: "send in progress",
    refreshPostStatus: vi.fn(async (postId: number) => {
      const pubs = await getDb().select().from(schema.publications).where(eq(schema.publications.postId, postId));
      if (pubs.every((p) => p.status === "published")) {
        await getDb().update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, postId));
      }
    }),
  };
});
vi.mock("../pipeline/edit.js", () => ({ editPost: vi.fn(async () => undefined) }));
vi.mock("../images/index.js", () => ({
  regenerateImages: vi.fn(async () => undefined),
  hasArt: vi.fn(async () => true),
  contactSheet: vi.fn(async () => Buffer.from("png")),
  mediaPath: (rel: string) => `/tmp/none/${rel}`,
}));

import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { testEnqueued } from "../jobs/queue.js";
import { approvePost } from "../pipeline/approve.js";
import { editPost } from "../pipeline/edit.js";
import { createManualPost, pickStory } from "../pipeline/pick.js";
import { isPaused } from "../api/runtime.js";
import { handleUpdate, parseCommand, resetGateForTests, type Incoming } from "./handlers.js";
import { parseCallback, cb } from "./callbacks.js";
import { publishNotice, sendPublishReport, sendReview, sendShortlist } from "./messages.js";
import { reportButtons, parseEditPrompt, editPromptText } from "./render.js";
import { setTelegramApi, settleBackground, type Keyboard, type SendOptions, type TgApi } from "./transport.js";

const CHAT = "1001";

type Sent = { id: number; text: string; opts?: SendOptions; photo?: boolean };

/** Records every call; no network. */
class FakeApi implements TgApi {
  sent: Sent[] = [];
  deleted: number[] = [];
  edits: { id: number; text?: string; buttons?: Keyboard }[] = [];
  answers: { id: string; text?: string; alert?: boolean }[] = [];
  private next = 100;
  async sendMessage(_chat: string, text: string, opts?: SendOptions) {
    const id = this.next++;
    this.sent.push({ id, text, ...(opts ? { opts } : {}) });
    return id;
  }
  async sendPhoto(_chat: string, _photo: unknown, caption: string) {
    const id = this.next++;
    this.sent.push({ id, text: caption, photo: true });
    return id;
  }
  async deleteMessage(_chat: string, id: number) {
    this.deleted.push(id);
  }
  async editText(_chat: string, id: number, text: string, buttons?: Keyboard) {
    this.edits.push({ id, text, ...(buttons ? { buttons } : {}) });
  }
  async editButtons(_chat: string, id: number, buttons?: Keyboard) {
    this.edits.push({ id, ...(buttons ? { buttons } : {}) });
  }
  async answerCallback(id: string, text?: string, alert?: boolean) {
    this.answers.push({ id, ...(text ? { text } : {}), ...(alert ? { alert } : {}) });
  }
  last() {
    return this.sent.at(-1)!;
  }
  lastAnswer() {
    return this.answers.at(-1);
  }
}

let api: FakeApi;

const press = (data: string, messageId?: number): Incoming => ({
  chatId: CHAT,
  callback: { id: `cb${Math.random()}`, data, ...(messageId !== undefined ? { messageId } : {}) },
});
const say = (text: string, replyTo?: Incoming["replyTo"]): Incoming => ({ chatId: CHAT, text, ...(replyTo ? { replyTo } : {}) });

async function makePost(status = "in_review", reviewMessageIds: number[] = []) {
  const [post] = await getDb()
    .insert(schema.posts)
    .values({ title: "Running nine agents", bodyMd: "First line.\n\nSecond line.", status: status as "in_review", reviewMessageIds })
    .returning();
  await getDb()
    .insert(schema.variants)
    .values([
      { postId: post!.id, platform: "linkedin", body: "LinkedIn text" },
      { postId: post!.id, platform: "x", body: "X text" },
      { postId: post!.id, platform: "threads", body: "Threads text", enabled: false },
    ]);
  return post!;
}

describe("telegram bot", () => {
  beforeEach(async () => {
    await resetTestDb();
    api = new FakeApi();
    setTelegramApi(api, CHAT);
    resetGateForTests();
    testEnqueued.length = 0;
    vi.clearAllMocks();
  });
  afterAll(async () => {
    setTelegramApi(undefined, "");
    await closeDb();
  });

  it("ignores other chats and records a warning", async () => {
    await handleUpdate({ chatId: 666, text: "/status" });
    await handleUpdate({ chatId: 666, callback: { id: "x", data: "ap:1", messageId: 1 } });
    expect(api.sent).toHaveLength(0);
    expect(api.answers).toHaveLength(0);
    const events = await getDb().select().from(schema.events).where(eq(schema.events.type, "telegram.unauthorized"));
    expect(events).toHaveLength(1); // throttled
    expect(events[0]?.level).toBe("warn");
    await handleUpdate({ chatId: undefined, text: "hi" });
    expect(api.sent).toHaveLength(0);
  });

  it("parses callback data strictly", () => {
    expect(parseCallback("ap:12")).toEqual({ op: "ap", id: 12 });
    expect(parseCallback("tg:3:l")).toEqual({ op: "tg", id: 3, p: "l" });
    expect(parseCallback("nt")).toEqual({ op: "nt" });
    expect(parseCallback("ap")).toBeNull();
    expect(parseCallback("ap:-1")).toBeNull();
    expect(parseCallback("ap:abc")).toBeNull();
    expect(parseCallback("tg:3:z")).toBeNull();
    expect(parseCallback("nt:5")).toBeNull();
    expect(parseCallback("ap:1:2")).toBeNull();
    expect(parseCallback("zz:1")).toBeNull();
    expect(parseCallback("x".repeat(65))).toBeNull();
    expect(parseCallback(undefined)).toBeNull();
    expect(cb("tg", 3, "l")).toBe("tg:3:l");
    expect(parseCommand("/write@postroom_bot  hello world")).toEqual({ name: "write", args: "hello world" });
  });

  it("answers bad buttons without acting", async () => {
    await handleUpdate(press("ap:notanumber", 5));
    expect(api.lastAnswer()?.text).toBe("That button no longer works.");
    expect(approvePost).not.toHaveBeenCalled();
  });

  it("sends a review card and replaces the old one", async () => {
    const post = await makePost("in_review", [1, 2, 3]);
    await sendReview(post.id);
    expect(api.deleted).toEqual([1, 2, 3]);
    expect(api.sent[0]?.photo).toBe(true);
    expect(api.sent[0]?.text).toContain("Running nine agents");
    // Two enabled platforms, then the control message.
    expect(api.sent).toHaveLength(4);
    expect(api.sent[1]?.text).toMatch(/^LinkedIn · 13\/3000 chars/);
    expect(api.sent[2]?.text).toMatch(/^X · 6\/280 chars/);
    const control = api.last();
    const labels = control.opts?.buttons?.flat().map((b) => b.text);
    expect(labels).toEqual(["Approve all", "Edit", "New image", "Platforms", "Schedule", "Skip"]);
    const [row] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, post.id));
    expect(row?.reviewMessageIds).toEqual(api.sent.map((s) => s.id));
    for (const s of api.sent) expect(s.text).not.toContain("\u2014");
  });

  it("approves from the current card and refuses stale or finished ones", async () => {
    const post = await makePost("in_review", [10, 11]);
    await handleUpdate(press(`ap:${post.id}`, 11));
    expect(approvePost).toHaveBeenCalledWith(post.id, { via: "telegram" });
    expect(api.last().text).toContain("Approved. Scheduled:");

    vi.clearAllMocks();
    await handleUpdate(press(`ap:${post.id}`, 3)); // an older card
    expect(api.lastAnswer()?.text).toBe("This card is out of date. Use the latest one.");

    await getDb().update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, post.id));
    await handleUpdate(press(`ap:${post.id}`, 11));
    expect(api.lastAnswer()?.text).toBe("Already published.");
    await handleUpdate(press(`sk:${post.id}`, 11));
    expect(api.lastAnswer()?.text).toBe("Already published.");
    expect(approvePost).not.toHaveBeenCalled();

    await handleUpdate(press(`ap:999`, 11));
    expect(api.lastAnswer()?.text).toBe("That post is gone.");
  });

  it("schedules for tomorrow 9:00 local time", async () => {
    const post = await makePost("in_review", [20]);
    await handleUpdate(press(`st:${post.id}`, 20));
    const call = vi.mocked(approvePost).mock.calls[0];
    const at = call?.[1].at as Date;
    expect(new Intl.DateTimeFormat("en-GB", { timeZone: "Etc/GMT-4", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at)).toBe("09:00");
    expect(at.getTime()).toBeGreaterThan(Date.now());
  });

  it("toggles platforms in place", async () => {
    const post = await makePost("in_review", [30]);
    await handleUpdate(press(`pl:${post.id}`, 30));
    expect(api.edits.at(-1)?.buttons?.flat().map((b) => b.text)).toEqual(["✅ LinkedIn", "✅ X", "⬜ Threads", "Back"]);
    await handleUpdate(press(`tg:${post.id}:t`, 30));
    expect(api.lastAnswer()?.text).toBe("Threads on.");
    const [threads] = await getDb().select().from(schema.variants).where(eq(schema.variants.platform, "threads"));
    expect(threads?.enabled).toBe(true);
  });

  it("runs the edit flow from the prompt reply", async () => {
    const post = await makePost("in_review", [40]);
    await handleUpdate(press(`ed:${post.id}`, 40));
    const prompt = api.last();
    expect(prompt.text).toBe(editPromptText(post.id, post.title, "all"));
    expect(prompt.opts?.buttons?.flat().map((b) => b.text)).toEqual(["All", "Article", "LinkedIn", "X"]);

    // Choose LinkedIn: the prompt text is edited in place.
    await handleUpdate(press(`et:${post.id}:l`, prompt.id));
    const edited = api.edits.at(-1)!;
    expect(parseEditPrompt(edited.text)).toEqual({ postId: post.id, target: "linkedin" });

    await handleUpdate(say("shorter, mention my Atlas setup", { messageId: prompt.id, text: edited.text!, fromBot: true }));
    await settleBackground();
    expect(editPost).toHaveBeenCalledWith(post.id, "linkedin", "shorter, mention my Atlas setup", "telegram");
    expect(api.last().text).toContain("On it.");

    // Replying to an old prompt after publishing does nothing.
    vi.clearAllMocks();
    await getDb().update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, post.id));
    const [li] = await getDb().select().from(schema.variants).where(and(eq(schema.variants.postId, post.id), eq(schema.variants.platform, "linkedin")));
    await getDb()
      .insert(schema.publications)
      .values({ postId: post.id, variantId: li!.id, platform: "linkedin", idempotencyKey: `k-${post.id}-out`, contentHash: "h", status: "published" });
    await handleUpdate(say("more", { messageId: prompt.id, text: prompt.text, fromBot: true }));
    expect(editPost).not.toHaveBeenCalled();
    expect(api.last().text).toContain("already out");
  });

  it("handles the shortlist", async () => {
    const [a, b] = await getDb()
      .insert(schema.stories)
      .values([
        { title: "Story A", score: 80, scoreReason: "Fits agents", status: "shortlisted", sourceCount: 3 },
        { title: "Story B", score: 70, status: "picked" },
      ])
      .returning();
    await sendShortlist([a!.id, b!.id]);
    const msg = api.last();
    expect(msg.text).toContain("1. Story A");
    expect(msg.text).toContain("Score 80 · 3 sources");
    expect(msg.opts?.buttons?.flat().map((x) => x.text)).toEqual(["Pick 1", "Pick 2", "None today", "Write about..."]);

    await handleUpdate(press(`pk:${a!.id}`, msg.id));
    expect(pickStory).toHaveBeenCalledWith(a!.id, "telegram");
    await handleUpdate(press(`pk:${b!.id}`, msg.id));
    expect(api.lastAnswer()?.text).toBe("Already picked. The draft is on its way.");
    expect(pickStory).toHaveBeenCalledTimes(1);

    await handleUpdate(press("wa", msg.id));
    const prompt = api.last();
    expect(prompt.opts?.forceReply).toBeDefined();
    await handleUpdate(say("https://example.com/news", { messageId: prompt.id, text: prompt.text, fromBot: true }));
    expect(createManualPost).toHaveBeenCalledWith("https://example.com/news", "telegram");
  });

  it("runs commands", async () => {
    await handleUpdate(say("/write my homelab backup setup"));
    expect(createManualPost).toHaveBeenCalledWith("my homelab backup setup", "telegram");
    expect(api.last().text).toContain("Post #77");

    await handleUpdate(say("/pause"));
    expect(await isPaused()).toBe(true);
    await handleUpdate(say("/status"));
    expect(api.last().text).toContain("Mode: DRY RUN, nothing is posted.");
    expect(api.last().text).toContain("Paused: yes");
    expect(api.last().text).toContain("Jobs: off");
    await handleUpdate(say("/resume"));
    expect(await isPaused()).toBe(false);

    await getDb().insert(schema.usage).values({ provider: "anthropic", model: "m", purpose: "draft", costUsd: 0.5 });
    await handleUpdate(say("/budget"));
    expect(api.last().text).toBe("AI spend today: $0.50 of $3.00\nThis month: $0.50 of $40.00");

    await handleUpdate(say("/queue"));
    expect(api.last().text).toBe("Nothing scheduled.");
    await handleUpdate(say("/today"));
    expect(api.last().text).toContain("No stories waiting on a pick.");
    await handleUpdate(say("/help"));
    expect(api.last().text).toContain("/write <link or idea>");
    await handleUpdate(say("/nonsense"));
    expect(api.last().text).toBe("I don't know that one. Send /help.");
    for (const s of api.sent) expect(s.text).not.toContain("\u2014");
  });

  it("reports publishing with safe retry buttons", async () => {
    const post = await makePost("partially_published");
    const variants = await getDb().select().from(schema.variants);
    const mk = (platform: "linkedin" | "x" | "threads", status: "published" | "failed" | "unknown") =>
      getDb()
        .insert(schema.publications)
        .values({
          postId: post.id,
          variantId: variants.find((v) => v.platform === platform)!.id,
          platform,
          idempotencyKey: `${post.id}-${platform}`,
          contentHash: "h",
          status,
          url: status === "published" ? "https://linkedin.com/p/1" : null,
          error: status === "failed" ? "upload step: 500 from the API" : null,
          // The attempt got as far as its request, so it ran as a dry run.
          ...(status === "failed" ? { request: { mode: "dry_run" } } : {}),
        })
        .returning()
        .then((r) => r[0]!);
    const ok = await mk("linkedin", "published");
    const failed = await mk("x", "failed");
    const unknown = await mk("threads", "unknown");

    expect(await sendPublishReport(post.id)).toBe(true);
    expect(await sendPublishReport(post.id)).toBe(false); // same outcome is not reported twice
    const report = api.last();
    expect(report.text).toContain("LinkedIn: published (dry run) https://linkedin.com/p/1");
    expect(report.text).toContain("X: failed (dry run). upload step: 500 from the API");
    expect(report.text).toContain("Threads: no clear answer from the platform. Check the platform before retrying.");
    const data = report.opts?.buttons?.flat().map((b) => ("data" in b ? b.data : ""));
    expect(data).toEqual([`rt:${failed.id}`, `mp:${unknown.id}`, `ra:${unknown.id}`]);
    expect(data).not.toContain(`rt:${unknown.id}`);
    expect(reportButtons([ok])).toEqual([]);

    // A plain retry on an unknown publication is refused.
    await handleUpdate(press(`rt:${unknown.id}`, report.id));
    expect(api.lastAnswer()).toMatchObject({ alert: true });
    expect(testEnqueued).toHaveLength(0);

    // Retry anyway needs a confirm step.
    await handleUpdate(press(`ra:${unknown.id}`, report.id));
    expect(api.edits.at(-1)?.buttons?.flat().map((b) => ("data" in b ? b.data : ""))).toEqual([`rc:${unknown.id}`, `cx:${unknown.id}`]);
    await handleUpdate(press(`rc:${unknown.id}`, report.id));
    expect(testEnqueued).toContainEqual(expect.objectContaining({ name: "publish.variant", data: { publicationId: unknown.id } }));

    // Failed retries straight away.
    await handleUpdate(press(`rt:${failed.id}`, report.id));
    expect(testEnqueued.filter((j) => j.name === "publish.variant")).toHaveLength(2);
    // A second tap on the same stale button does not post twice.
    await handleUpdate(press(`rt:${failed.id}`, report.id));
    expect(api.lastAnswer()?.text).toBe("Already queued or running.");
    expect(testEnqueued.filter((j) => j.name === "publish.variant")).toHaveLength(2);
  });

  it("marks an unknown publication as published after a confirm", async () => {
    const post = await makePost("publishing");
    const [v] = await getDb().select().from(schema.variants).where(eq(schema.variants.platform, "linkedin"));
    const [pub] = await getDb()
      .insert(schema.publications)
      .values({ postId: post.id, variantId: v!.id, platform: "linkedin", idempotencyKey: "k1", contentHash: "h", status: "unknown" })
      .returning();
    await handleUpdate(press(`mp:${pub!.id}`, 500));
    expect(api.lastAnswer()?.alert).toBe(true);
    await handleUpdate(press(`mc:${pub!.id}`, 500));
    expect(api.lastAnswer()?.text).toBe("Marked as published.");
    const [row] = await getDb().select().from(schema.publications).where(eq(schema.publications.id, pub!.id));
    expect(row?.status).toBe("published");
    const [p] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, post.id));
    expect(p?.status).toBe("published");
  });

  it("approves a newsletter once", async () => {
    const [n] = await getDb().insert(schema.newsletters).values({ weekStart: "2026-12-14", subject: "Week 50", bodyMd: "Hello", status: "draft" }).returning();
    await handleUpdate(press(`na:${n!.id}`, 1));
    expect(api.lastAnswer()?.text).toBe("Approved. Sending now.");
    expect(testEnqueued).toContainEqual(expect.objectContaining({ name: "newsletter.send", data: { newsletterId: n!.id } }));
    await handleUpdate(press(`na:${n!.id}`, 1));
    expect(api.lastAnswer()?.text).toBe("Already approved.");
  });

  it("never offers Retry for cancelled publications and folds per-post notices into the report", async () => {
    const post = await makePost("in_review");
    const [v] = await getDb().select().from(schema.variants).where(eq(schema.variants.platform, "linkedin"));
    const [pub] = await getDb()
      .insert(schema.publications)
      .values({ postId: post.id, variantId: v!.id, platform: "linkedin", idempotencyKey: "c1", contentHash: "h", status: "failed", error: "approval revoked" })
      .returning();
    expect(reportButtons([pub!])).toEqual([]);
    await handleUpdate(press(`rt:${pub!.id}`, 1));
    expect(api.lastAnswer()?.text).toContain("cancelled");
    expect(testEnqueued).toHaveLength(0);

    await publishNotice("LinkedIn published: https://x", { level: "info", kind: "published", postId: 1, publicationId: 2 });
    expect(api.sent).toHaveLength(0);
    await publishNotice("LinkedIn token expires in 5 days", { level: "warn", kind: "account" });
    expect(api.last().text).toBe("LinkedIn token expires in 5 days");
  });

  it("does nothing when the bot is not running", async () => {
    setTelegramApi(undefined, "");
    const post = await makePost();
    await sendReview(post.id);
    await handleUpdate(say("/status"));
    expect(api.sent).toHaveLength(0);
  });
});
