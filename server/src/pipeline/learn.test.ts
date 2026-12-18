import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { configureProviders } from "../providers/registry.js";
import { fakeProviders } from "../providers/fake.js";
import { getSettings } from "../lib/settings.js";
import { learnFromEdits, voiceExamples } from "./learn.js";

describe("learning loop", () => {
  beforeEach(resetTestDb);
  afterAll(closeDb);

  it("adds rules backed by 2+ edits, fixes em dashes, marks edits learned", async () => {
    const db = getDb();
    const rows = await db
      .insert(schema.editEvents)
      .values([1, 2, 3].map((i) => ({ platform: "linkedin" as const, instruction: "cut the intro", before: `Headline restated ${i}. Real point.`, after: "Real point.", via: "web" as const })))
      .returning();
    const ids = rows.map((r) => r.id);
    const { providers, calls } = fakeProviders(() =>
      JSON.stringify({
        rules: [
          { rule: "Cut the first sentence — when it restates the headline.", editIds: [ids[0], ids[1]] },
          { rule: "A rule with weak support.", editIds: [ids[2]] },
          { rule: "Plain, direct sentences. Short paragraphs.", editIds: ids },
          { rule: "Made up ids only.", editIds: [999, 1000] },
        ],
      }),
    );
    configureProviders(providers);

    const before = (await getSettings()).profile.voiceRules.length;
    expect(await learnFromEdits()).toEqual({ rulesAdded: 1 });
    expect(calls[0]!.purpose).toBe("learn");
    expect(calls[0]!.tier).toBe("writer");
    const rules = (await getSettings()).profile.voiceRules;
    expect(rules).toHaveLength(before + 1);
    expect(rules.at(-1)).toBe("Cut the first sentence, when it restates the headline.");
    expect((await db.select().from(schema.editEvents)).every((e) => e.learned)).toBe(true);

    // Nothing new to learn: no model call.
    expect(await learnFromEdits()).toEqual({ rulesAdded: 0 });
    expect(calls).toHaveLength(1);
  });

  it("voiceExamples picks the most similar samples when embeddings exist, else the newest", async () => {
    const db = getDb();
    const { providers } = fakeProviders();
    configureProviders(providers);
    expect(await voiceExamples()).toEqual([]);

    await db.insert(schema.voiceSamples).values([
      { origin: "blog", text: "zzzz zzzz", createdAt: new Date("2026-01-01") },
      { origin: "blog", text: "aaaa bbbb", createdAt: new Date("2026-02-01") },
      { origin: "blog", text: "newest sample", createdAt: new Date("2026-03-01") },
    ]);
    expect(await voiceExamples(2)).toEqual(["newest sample", "aaaa bbbb"]);

    const all = await db.select().from(schema.voiceSamples);
    const vectors = await providers.embed!.embed(all.map((s) => s.text), "x");
    for (const [i, s] of all.entries()) {
      await db.update(schema.voiceSamples).set({ embedding: vectors[i]! }).where(eqId(s.id));
    }
    expect((await voiceExamples(1, "zzz zz"))[0]).toBe("zzzz zzzz");
  });
});

function eqId(id: number) {
  return eq(schema.voiceSamples.id, id);
}
