import { stepsFor } from "../lib/progress.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { configureProviders } from "../providers/registry.js";
import { fakeProviders } from "../providers/fake.js";
import type { LLMRequest } from "../providers/types.js";
import { JOBS, runAsAttempt, testEnqueued } from "../jobs/queue.js";
import { researchPost } from "./research.js";
import { buildVariant, draftPost, xLength } from "./write.js";
import { editPost } from "./edit.js";

const ITEM_URL = "https://news.example.com/agents-2";
const FACT_URL = "https://example.com/source"; // what the fake search returns
const LONG_X = "This is far too long for X. ".repeat(14);

type Req = LLMRequest & { model: string };

/** Script answers by step. The system prompt starts with "Task: <step>". */
function scripted(overrides: Partial<Record<string, (req: Req, n: number) => string>> = {}) {
  const counts: Record<string, number> = {};
  return (req: Req): string => {
    const step = req.system.match(/^Task: ([a-z ]+?)[.:]/)?.[1] ?? req.purpose;
    counts[step] = (counts[step] ?? 0) + 1;
    const o = overrides[step];
    if (o) return o(req, counts[step]!);
    switch (step) {
      case "research brief":
        return JSON.stringify({
          brief: "Agent Kit 2 shipped with MCP support — builders can wire tools faster.",
          facts: [
            { claim: "Agent Kit 2 adds MCP support — natively.", sourceUrl: FACT_URL, quote: "native MCP support" },
            { claim: "It is free for personal use.", sourceUrl: ITEM_URL },
            { claim: "Invented claim.", sourceUrl: "https://not-in-material.example/x" },
          ],
        });
      case "angle":
        return '{"angle": "How I would plug this into my own agent stack."}';
      case "outline":
        return JSON.stringify({ title: "Agent Kit 2", sections: [{ heading: "What shipped", point: "MCP support" }] });
      case "article draft":
      case "revise":
      case "edit article":
        return JSON.stringify({
          title: step === "edit article" ? "Agent Kit 2, edited" : "Agent Kit 2 — what changed for builders",
          bodyMd: `Agent Kit 2 is out — and it speaks MCP. See [the notes](${FACT_URL}).\n\n## Why it matters\n\nI run agents at home. Also [a random blog](https://unlisted.example.org/post).`,
          seoDescription: "Agent Kit 2 adds native MCP support. Here is what that changes for people who build agents at home and at work, and what to try first this week with it.",
          tags: ["AI", "Agents", "ai"],
        });
      case "critic":
        return JSON.stringify({
          checks: {
            unsupported_claims: { score: 70, notes: ["random blog link is not in facts"] },
            voice: { score: 85, notes: [] },
            hook: { score: 90, notes: "fine" },
            structure: { score: 80, notes: [] },
            rules: { score: 60, notes: ["em dash in title"] },
          },
          hardFailures: ["unsourced link"],
        });
      case "linkedin post":
        return JSON.stringify({ body: "Agent Kit 2 shipped — with MCP.\n\nHere is why I care.", firstComment: "Full write-up:", hashtags: ["#AI", "agents", "mcp", "extra"] });
      case "x post":
        return JSON.stringify({ posts: ["Agent Kit 2 speaks MCP now. Short take."] });
      case "threads post":
        return JSON.stringify({ body: "Agent Kit 2 now speaks MCP. Worth a look if you run agents." });
      case "instagram post":
        return JSON.stringify({
          caption: "Agent Kit 2 adds MCP. Full article, link in bio.",
          hashtags: ["ai", "agents", "mcp", "automation", "homelab"],
          carousel: [1, 2, 3, 4, 5].map((i) => ({ heading: `Slide ${i}`, body: `Point ${i}` })),
        });
      default:
        return "{}";
    }
  };
}

async function seedPost(): Promise<number> {
  const db = getDb();
  const [story] = await db
    .insert(schema.stories)
    .values({ title: "Agent Kit 2 released", summary: "New version with MCP.", status: "picked", score: 80 })
    .returning();
  await db.insert(schema.items).values({ url: ITEM_URL, canonicalUrl: ITEM_URL, title: "Agent Kit 2 is here", summary: "Free for personal use.", storyId: story!.id });
  const [post] = await db.insert(schema.posts).values({ storyId: story!.id, status: "drafting" }).returning();
  return post!.id;
}

describe("writing pipeline", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterAll(closeDb);

  it("research -> draft -> variants writes the rows and queues the next jobs", async () => {
    const { providers, calls } = fakeProviders(scripted());
    configureProviders(providers);
    const postId = await seedPost();
    const db = getDb();

    await researchPost(postId);
    const [research] = await db.select().from(schema.research).where(eq(schema.research.postId, postId));
    expect(research).toBeDefined();
    expect(research!.facts.map((f) => f.sourceUrl).sort()).toEqual([FACT_URL, ITEM_URL]);
    expect(research!.facts.every((f) => !f.claim.includes("—"))).toBe(true);
    expect(research!.brief).not.toContain("—");
    expect(research!.sources.map((s) => s.url)).toContain(FACT_URL);
    expect(testEnqueued).toEqual([{ name: JOBS.draftPost, data: { postId }, opts: {} }]);
    expect(calls.find((c) => c.purpose === "research")?.messages[0]?.content).toContain("<sources>");

    await draftPost(postId);
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("drafting");
    expect(post!.version).toBe(2);
    expect(post!.title).toBe("Agent Kit 2, what changed for builders");
    expect(post!.slug).toBe("agent-kit-2-what-changed-for-builders");
    expect(post!.bodyMd).not.toMatch(/—/);
    expect(post!.seoDescription.length).toBeLessThanOrEqual(155);
    expect(post!.tags).toEqual(["ai", "agents"]);
    expect(post!.angle).toBe("How I would plug this into my own agent stack.");
    const q = post!.quality!;
    expect(q.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining(["unsupported_claims", "voice", "hook", "structure", "rules", "code_rules", "variant_x", "variant_linkedin"]),
    );
    expect(q.hardFailures).toContain("unsourced link: https://unlisted.example.org/post");
    expect(q.checks.find((c) => c.name === "code_rules")!.notes.join(" ")).toMatch(/fixed \d+ em dash/);
    const [story] = await db.select().from(schema.stories);
    expect(story!.status).toBe("drafted");

    const variants = await db.select().from(schema.variants).where(eq(schema.variants.postId, postId));
    expect(variants.map((v) => v.platform).sort()).toEqual(["blog", "instagram", "linkedin", "threads", "x"]);
    const link = "https://example.com/articles/agent-kit-2-what-changed-for-builders";
    const by = Object.fromEntries(variants.map((v) => [v.platform, v]));
    expect(by.blog!.body).toBe(post!.bodyMd);
    expect(by.linkedin!.body).not.toContain("http");
    expect(by.linkedin!.body).not.toContain("—");
    expect(by.linkedin!.body.endsWith("#AI #agents #mcp")).toBe(true);
    expect(by.linkedin!.extras.firstComment).toContain(link);
    expect(by.x!.body.endsWith(link)).toBe(true);
    expect(by.threads!.body.endsWith(link)).toBe(true);
    expect(by.instagram!.extras.carousel).toHaveLength(5);
    expect(by.instagram!.body).toContain("#homelab");
    for (const v of variants) expect(v.body).not.toContain("—");

    // Images are made inside the draft job now (art alongside the platform versions), then review.send.
    expect(testEnqueued.map((j) => j.name)).toEqual([JOBS.draftPost, JOBS.reviewSend]);
    expect(testEnqueued[1]!.data).toEqual({ postId });

    // Every step of the run is tracked for the live progress view.
    const steps = await stepsFor(postId);
    expect(steps.map((st) => st.key)).toEqual([
      "search", "facts", "angle", "outline", "draft", "critic", "revise",
      "variant_linkedin", "variant_x", "variant_threads", "variant_instagram", "images", "cards",
    ]);
    for (const st of steps) expect(["done", "skipped"]).toContain(st.state);
    expect(steps.find((st) => st.key === "angle")!.state).toBe("done");
    // By default no paid art is made while drafting: it waits for the owner's approval or a tap on Make art.
    expect(steps.find((st) => st.key === "images")).toMatchObject({ state: "skipped", detail: expect.stringMatching(/approve/) });
    expect(calls.some((c) => c.purpose === "image_prompt")).toBe(false);
    expect(steps.find((st) => st.key === "variant_instagram")!.detail).toMatch(/^5 slides/);
    expect(steps.find((st) => st.key === "variant_x")!.detail).toMatch(/thread|Single post/);
    expect(steps.find((st) => st.key === "draft")!.detail).toMatch(/words$/);
    expect(steps.every((st) => st.state === "skipped" || (st.startedAt && st.endedAt))).toBe(true);
    const critic = calls.find((c) => c.purpose === "critic")!;
    expect(critic.tier).toBe("flagship");
    expect(calls.find((c) => c.purpose === "draft")!.system).toContain("Never use the em dash character");
    // Every prompt carries the hard rules.
    // The art director prompt (image_prompt) writes no text for readers, so it has its own rules.
    for (const c of calls.filter((c) => !["critic", "research", "image_prompt"].includes(c.purpose))) expect(c.system).toContain("Hard rules");
  });

  it("retries an X variant once when it overflows", async () => {
    const { providers, calls } = fakeProviders(
      scripted({
        "x post": (_req, n) => JSON.stringify({ posts: n === 1 ? [LONG_X] : ["Short and sharp."] }),
      }),
    );
    configureProviders(providers);
    const postId = await seedPost();
    await researchPost(postId);
    await draftPost(postId);
    const xCalls = calls.filter((c) => c.system.startsWith("Task: x post"));
    expect(xCalls).toHaveLength(2);
    expect(xCalls[1]!.messages[0]!.content).toMatch(/limit 280/);
    const [x] = await getDb().select().from(schema.variants).where(eq(schema.variants.platform, "x"));
    expect(x!.body.startsWith("Short and sharp.")).toBe(true);
    expect(xLength(x!.body)).toBeLessThanOrEqual(280);
  });

  it("flags an X variant that still overflows after the retry", async () => {
    const { providers } = fakeProviders(scripted({ "x post": () => JSON.stringify({ posts: [LONG_X] }) }));
    configureProviders(providers);
    const postId = await seedPost();
    await researchPost(postId);
    await draftPost(postId);
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.quality!.hardFailures.some((h) => h.startsWith("variant_x:"))).toBe(true);
  });

  it("researches a manual seed URL without a story", async () => {
    const seedUrl = "https://myblog.example.com/atlas-notes";
    const { providers, calls } = fakeProviders(
      scripted({
        "research brief": () =>
          JSON.stringify({ brief: "Notes on Atlas.", facts: [{ claim: "Atlas runs nine agents.", sourceUrl: `${seedUrl}/` }] }),
      }),
    );
    configureProviders(providers);
    const [post] = await getDb().insert(schema.posts).values({ seed: `Write about this ${seedUrl}` }).returning();
    await researchPost(post!.id);
    const [r] = await getDb().select().from(schema.research).where(eq(schema.research.postId, post!.id));
    expect(r!.storyId).toBeNull();
    expect(r!.facts).toEqual([{ claim: "Atlas runs nine agents.", sourceUrl: seedUrl }]);
    expect(calls[0]!.messages[0]!.content).toContain(seedUrl);
  });

  it("marks the post failed when research cannot produce valid output", async () => {
    const { providers } = fakeProviders(scripted({ "research brief": () => "not json" }));
    configureProviders(providers);
    const postId = await seedPost();
    await expect(researchPost(postId)).rejects.toThrow();
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("failed");
    expect(post!.error).toMatch(/^research:/);
    expect(testEnqueued).toEqual([]);
  });

  it("keeps the post in drafting while an automatic retry is coming", async () => {
    const { providers } = fakeProviders(scripted({ "research brief": () => "not json" }));
    configureProviders(providers);
    const postId = await seedPost();
    await expect(runAsAttempt(0, 3, () => researchPost(postId))).rejects.toThrow();
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("drafting");
    expect(post!.error).toBeNull();
    const steps = await stepsFor(postId);
    expect(steps.find((s) => s.key === "facts")).toMatchObject({ state: "failed", detail: expect.stringMatching(/^Trying again/) });
    expect(steps.find((s) => s.key === "draft")!.state).toBe("pending");
  });

  it("fails the post on the last attempt and stops showing later steps as waiting", async () => {
    const { providers } = fakeProviders(scripted({ "research brief": () => "not json" }));
    configureProviders(providers);
    const postId = await seedPost();
    await expect(runAsAttempt(3, 3, () => researchPost(postId))).rejects.toThrow();
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("failed");
    const steps = await stepsFor(postId);
    expect(steps.find((s) => s.key === "draft")).toMatchObject({ state: "skipped", detail: "Stopped before this step" });
  });

  it("stops at once, without a retry, when the AI account is out of credit", async () => {
    const credit = "anthropic 400: 400 Your credit balance is too low to access the Anthropic API.";
    const { providers } = fakeProviders(scripted({ outline: () => { throw new Error(credit); } }));
    configureProviders(providers);
    const postId = await seedPost();
    await researchPost(postId);
    await expect(runAsAttempt(0, 3, () => draftPost(postId))).resolves.toBeUndefined();
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("failed");
    expect(post!.error).toBe("draft: Your Anthropic account is out of credit. Add credit on its billing page, then press Try again.");
    const steps = await stepsFor(postId);
    expect(steps.find((s) => s.key === "outline")!.state).toBe("failed");
    expect(steps.find((s) => s.key === "draft")!.state).toBe("skipped");
  });

  it("edit revokes approvals, logs edit_events, bumps versions and queues a review", async () => {
    const { providers } = fakeProviders(scripted());
    configureProviders(providers);
    const postId = await seedPost();
    await researchPost(postId);
    await draftPost(postId);
    const db = getDb();
    await db.insert(schema.approvals).values({ postId, contentHash: "abc", approvedVia: "telegram" });
    const [before] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
    const [liBefore] = await db.select().from(schema.variants).where(eq(schema.variants.platform, "linkedin"));
    testEnqueued.length = 0;

    await editPost(postId, "linkedin", "shorter, mention my Atlas setup", "telegram");

    const approvals = await db.select().from(schema.approvals).where(eq(schema.approvals.postId, postId));
    expect(approvals.every((a) => a.revokedAt instanceof Date)).toBe(true);
    const edits = await db.select().from(schema.editEvents);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ postId, platform: "linkedin", instruction: "shorter, mention my Atlas setup", via: "telegram", learned: false });
    expect(edits[0]!.before).toContain("Agent Kit 2 shipped");
    const [liAfter] = await db.select().from(schema.variants).where(eq(schema.variants.platform, "linkedin"));
    expect(liAfter!.version).toBe(liBefore!.version + 1);
    const [after] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(after!.version).toBe(before!.version + 1);
    expect(testEnqueued.map((j) => j.name)).toEqual([JOBS.reviewSend]);
    const events = await db.select().from(schema.events).where(eq(schema.events.type, "post.edited"));
    expect(events[0]).toMatchObject({ actor: "telegram", entityId: postId });

    // Article edits also rewrite the variants.
    await editPost(postId, "article", "make the title calmer", "web");
    const [edited] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(edited!.title).toBe("Agent Kit 2, edited");
    expect(edited!.slug).toBe(before!.slug);
    const articleEdits = await db.select().from(schema.editEvents).where(eq(schema.editEvents.platform, "article"));
    expect(articleEdits).toHaveLength(1);
    const [blog] = await db.select().from(schema.variants).where(eq(schema.variants.platform, "blog"));
    expect(blog!.body).toBe(edited!.bodyMd);
  });
});

describe("buildVariant", () => {
  const link = "https://site.example/articles/a";
  it("moves the X link to the last post of a thread", () => {
    const v = buildVariant("x", { posts: [`one ${link}`, "two", "three"] }, link, []);
    expect(v.extras.thread).toHaveLength(3);
    expect(v.extras.thread![0]).not.toContain(link);
    expect(v.extras.thread![2]!.endsWith(link)).toBe(true);
    expect(v.problems).toEqual([]);
  });
  it("reports banned phrases and bad carousel sizes", () => {
    const v = buildVariant("instagram", { caption: "This is a game-changer", hashtags: [], carousel: [{ heading: "a", body: "b" }] }, link, ["game-changer"]);
    expect(v.problems.join(" ")).toMatch(/banned phrase/);
    expect(v.problems.join(" ")).toMatch(/5 to 7 slides/);
  });
});
