import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { configureProviders } from "../providers/registry.js";
import { fakeProviders } from "../providers/fake.js";
import type { EmbeddingProvider } from "../providers/types.js";
import { clusterNew } from "./cluster.js";

/** Keyword vectors: texts sharing the topic word get cosine 1, others 0. */
const TOPICS = ["qwen", "flowkit", "homelab", "claude"];
const keywordEmbed: EmbeddingProvider = {
  name: "ollama",
  async embed(texts) {
    return texts.map((t) => {
      const v = TOPICS.map((k) => (t.toLowerCase().includes(k) ? 1 : 0));
      v.push(v.some((x) => x) ? 0 : 1);
      return v;
    });
  },
};

async function source(kind: "rss" | "reddit", name: string) {
  const [s] = await getDb().insert(schema.sources).values({ kind, name, url: `https://${name}.test` }).returning();
  return s!.id;
}

async function item(sourceId: number, title: string, summary = "", url = `https://x.test/${encodeURIComponent(title)}`) {
  await getDb().insert(schema.items).values({ sourceId, url, canonicalUrl: url, title, summary, publishedAt: new Date() });
}

describe("clusterNew", () => {
  beforeEach(resetTestDb);
  afterAll(closeDb);

  it("groups items by embedding similarity and keeps the best title and summary", async () => {
    configureProviders({ ...fakeProviders().providers, embed: keywordEmbed });
    const rss = await source("rss", "blog");
    const red = await source("reddit", "sub");
    await item(red, "qwen go brrr", "short");
    await item(rss, "Qwen 4 released with a 1M context window for local use", "A much longer summary of the Qwen release with details.");
    await item(red, "My flowkit workflow for invoices");
    expect(await clusterNew()).toEqual({ stories: 2 });

    const stories = await getDb().select().from(schema.stories).orderBy(schema.stories.id);
    expect(stories).toHaveLength(2);
    const qwen = stories.find((s) => s.title.startsWith("Qwen 4"))!;
    expect(qwen.sourceCount).toBe(2);
    expect(qwen.summary).toContain("much longer summary");
    const items = await getDb().select().from(schema.items);
    expect(items.every((i) => i.storyId !== null && (i.embedding?.length ?? 0) === 5)).toBe(true);

    // A later run attaches to the existing story.
    const other = await source("rss", "other");
    await item(other, "Benchmarks: Qwen 4 on a single 3090");
    expect(await clusterNew()).toEqual({ stories: 1 });
    const [again] = (await getDb().select().from(schema.stories).orderBy(schema.stories.id)).filter((s) => s.id === qwen.id);
    expect((await getDb().select().from(schema.stories)).length).toBe(2);
    expect(again!.sourceCount).toBe(3);
  });

  it("falls back to title token overlap without embeddings", async () => {
    const { providers } = fakeProviders();
    configureProviders({ ...providers, embed: undefined });
    const a = await source("rss", "a");
    const b = await source("rss", "b");
    await item(a, "OpenAI releases GPT-6 with agents API");
    await item(b, "OpenAI releases GPT-6 agents API today");
    await item(b, "A tour of my homelab rack");
    expect(await clusterNew()).toEqual({ stories: 2 });
    const stories = await getDb().select().from(schema.stories);
    expect(stories.map((s) => s.sourceCount).sort()).toEqual([1, 2]);
    const items = await getDb().select().from(schema.items);
    expect(items.every((i) => i.embedding === null)).toBe(true);
  });

  it("does nothing when every item already has a story", async () => {
    configureProviders(fakeProviders().providers);
    expect(await clusterNew()).toEqual({ stories: 0 });
  });
});
