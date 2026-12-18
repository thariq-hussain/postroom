import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { configureProviders } from "../providers/registry.js";
import { fakeProviders } from "../providers/fake.js";
import { cleanHighlights, highlightShortlisted } from "./highlight.js";

const SUMMARY =
  "Acme released Agent Kit 2 on Tuesday. The new version cuts tool-call latency by 40 percent and adds offline evals, which means teams can test agents without paying for live calls. Pricing stays the same.";

async function story(status: (typeof schema.stories.$inferInsert)["status"], summary = SUMMARY) {
  const [s] = await getDb().insert(schema.stories).values({ title: "Agent Kit 2", summary, status, score: 80 }).returning();
  return s!.id;
}
const get = async (id: number) => (await getDb().select().from(schema.stories).where(eq(schema.stories.id, id)))[0]!;

describe("cleanHighlights", () => {
  it("keeps exact phrases in reading order and drops the rest", () => {
    expect(
      cleanHighlights(SUMMARY, ["teams can test agents without paying for live calls", "cuts tool-call latency by 40 percent", "makes agents 10x better"]),
    ).toEqual(["cuts tool-call latency by 40 percent", "teams can test agents without paying for live calls"]);
  });
  it("drops overlaps, trailing punctuation and quotes, and stops at three", () => {
    expect(cleanHighlights(SUMMARY, ['"Acme released Agent Kit 2."', "Agent Kit 2 on Tuesday", "adds offline evals", "Pricing stays the same", "the new version"])).toEqual([
      "Acme released Agent Kit 2",
      "adds offline evals",
      "Pricing stays the same",
    ]);
  });
});

describe("highlightShortlisted", () => {
  beforeEach(resetTestDb);
  afterAll(closeDb);

  it("marks shortlisted stories once and leaves other stories alone", async () => {
    const fake = fakeProviders((req) => {
      const list = JSON.parse(req.messages[0]!.content) as { id: number }[];
      return JSON.stringify({ stories: list.map((s) => ({ id: s.id, highlights: ["cuts tool-call latency by 40 percent", "not in the text at all"] })) });
    });
    configureProviders({ ...fake.providers, embed: undefined });
    const a = await story("shortlisted");
    const b = await story("new");
    expect(await highlightShortlisted()).toEqual({ highlighted: 1 });
    expect((await get(a)).highlights).toEqual(["cuts tool-call latency by 40 percent"]);
    expect((await get(a)).highlightedAt).not.toBeNull();
    expect((await get(b)).highlightedAt).toBeNull();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.purpose).toBe("highlight");

    await highlightShortlisted();
    expect(fake.calls).toHaveLength(1);
  });

  it("skips short summaries without a model call", async () => {
    const fake = fakeProviders(() => "{}");
    configureProviders({ ...fake.providers, embed: undefined });
    const a = await story("shortlisted", "Short note.");
    await highlightShortlisted();
    expect(fake.calls).toHaveLength(0);
    expect((await get(a)).highlightedAt).not.toBeNull();
    expect((await get(a)).highlights).toEqual([]);
  });

  it("leaves stories unmarked to try again when the model fails", async () => {
    const fake = fakeProviders(() => "not json");
    configureProviders({ ...fake.providers, embed: undefined });
    const a = await story("shortlisted");
    expect(await highlightShortlisted()).toEqual({ highlighted: 0 });
    expect((await get(a)).highlightedAt).toBeNull();
  });
});
