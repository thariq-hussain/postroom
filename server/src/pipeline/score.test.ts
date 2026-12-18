import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { configureProviders } from "../providers/registry.js";
import { fakeProviders } from "../providers/fake.js";
import { blendScore, hitsAvoidList, scoreNew } from "./score.js";
import { getSettings, updateSetting } from "../lib/settings.js";

type Req = { messages: { content: string }[] };
function scriptedModel(scoreFor: (title: string) => number, extra: (title: string) => Record<string, unknown> = () => ({})) {
  return (req: Req) => {
    const list = JSON.parse(req.messages[0]!.content.replace(/^Score these stories:\n/, "")) as { id: number; title: string }[];
    return JSON.stringify({
      stories: list.map((s) => ({ id: s.id, score: scoreFor(s.title), reason: "Fits their agent work — very relevant.", angle: "Compare with Atlas.", topicTags: ["Agents"], ...extra(s.title) })),
    });
  };
}

async function story(title: string, opts: { sourceScore?: number; sourceCount?: number; weight?: number } = {}) {
  const [s] = await getDb().insert(schema.stories).values({ title, summary: `${title} summary`, sourceCount: opts.sourceCount ?? 1 }).returning();
  const [src] = await getDb().insert(schema.sources).values({ kind: "rss", name: "s", url: `https://s${s!.id}.test`, weight: opts.weight ?? 1 }).returning();
  const url = `https://x.test/${s!.id}`;
  await getDb().insert(schema.items).values({ sourceId: src!.id, url, canonicalUrl: url, title, storyId: s!.id, sourceScore: opts.sourceScore ?? null });
  return s!.id;
}

describe("blendScore", () => {
  const base = { modelScore: 70, maxSourceScore: null, sourceCount: 1, sourceWeight: 1, avoided: false, repeatsRecentPost: false };
  it("is mostly the model score", () => {
    expect(blendScore(base)).toBe(56);
    expect(blendScore({ ...base, modelScore: 100 })).toBe(80);
  });
  it("adds engagement, coverage and source weight, capped at 100", () => {
    expect(blendScore({ ...base, maxSourceScore: 999 })).toBe(66);
    expect(blendScore({ ...base, sourceCount: 3 })).toBe(64);
    expect(blendScore({ ...base, sourceWeight: 1.2 })).toBe(58);
    expect(blendScore({ ...base, modelScore: 100, maxSourceScore: 5000, sourceCount: 9, sourceWeight: 3 })).toBe(100);
  });
  it("penalizes the avoid list and repeats", () => {
    expect(blendScore({ ...base, avoided: true })).toBe(16);
    expect(blendScore({ ...base, repeatsRecentPost: true })).toBe(26);
    expect(blendScore({ ...base, modelScore: 10, avoided: true })).toBe(0);
  });
  it("matches avoid terms on word boundaries", () => {
    expect(hitsAvoidList("New gaming GPU benchmark", ["gaming"])).toBe(true);
    expect(hitsAvoidList("Bargaming is not a word", ["gaming"])).toBe(false);
    expect(hitsAvoidList("Crypto price moves today", ["crypto price moves"])).toBe(true);
  });
});

describe("scoreNew", () => {
  beforeEach(resetTestDb);
  afterAll(closeDb);

  it("scores in batches of 10 with the fast tier and stores reason, angle and tags without em dashes", async () => {
    const fake = fakeProviders(scriptedModel(() => 70));
    configureProviders({ ...fake.providers, embed: undefined });
    const { profile } = await getSettings();
    await updateSetting("profile", { ...profile, ownProjects: ["Atlas, a home agent stack"] });
    for (let i = 0; i < 12; i++) await story(`Agent framework number ${i}`);
    expect(await scoreNew()).toEqual({ scored: 12 });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls.every((c) => c.purpose === "score" && c.model === "claude-haiku-5-5")).toBe(true);
    expect(fake.calls[0]!.system).toContain("Atlas");
    const rows = await getDb().select().from(schema.stories);
    expect(rows.every((r) => r.score === 56 && r.scoredAt)).toBe(true);
    expect(rows[0]!.scoreReason).not.toContain("—");
    expect(rows[0]!.topicTags).toEqual(["agents"]);
    expect(rows[0]!.angle).toBe("Compare with Atlas.");
    expect(await scoreNew()).toEqual({ scored: 0 });
  });

  it("blends engagement and penalizes avoid-list topics and recent repeats", async () => {
    const fake = fakeProviders(scriptedModel((t) => (t.includes("flagged") ? 80 : 70), (t) => ({ avoid: t.includes("flagged") })));
    configureProviders({ ...fake.providers, embed: undefined });
    const hot = await story("Local agents on one GPU", { sourceScore: 999, sourceCount: 3 });
    const gaming = await story("Best gaming laptops this week");
    const flagged = await story("Story the model flagged");
    const repeat = await story("How I run nine agents with Atlas");
    await getDb().insert(schema.posts).values({ title: "How I run nine agents with Atlas at home", status: "published" });
    await scoreNew();
    const score = async (id: number) => (await getDb().select().from(schema.stories).where(eq(schema.stories.id, id)))[0]!;
    expect((await score(hot)).score).toBe(56 + 10 + 8);
    expect((await score(gaming)).score).toBe(16);
    expect((await score(gaming)).scoreReason).toContain("avoid list");
    expect((await score(flagged)).score).toBe(64 - 40);
    expect((await score(repeat)).score).toBe(26);
  });

  it("stops quietly when the budget is spent", async () => {
    configureProviders(fakeProviders(scriptedModel(() => 70)).providers);
    await getDb().insert(schema.usage).values({ provider: "anthropic", model: "x", purpose: "draft", costUsd: 100 });
    await story("Anything");
    expect(await scoreNew()).toEqual({ scored: 0 });
    const ev = await getDb().select().from(schema.events).where(eq(schema.events.type, "score.budget"));
    expect(ev).toHaveLength(1);
  });
});
