import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { testEnqueued } from "../jobs/queue.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { imageWorkActive } from "../lib/image-runs.js";
import { seedPost } from "../publishers/testkit.js";

const art = vi.hoisted(() => ({ has: false, order: [] as string[] }));
vi.mock("../images/index.js", () => ({
  hasArt: vi.fn(async () => art.has),
  makeArtForApproval: vi.fn(async () => {
    art.order.push("art");
    art.has = true;
    return { outcome: { wide: "new", tall: "new" }, errors: [], provider: "gemini" };
  }),
}));
vi.mock("../push/notify.js", () => ({ pushPostStopped: vi.fn(async () => undefined) }));

import { makeArtForApproval } from "../images/index.js";
import { approveWithArt, artNeededFirst } from "./approve-art.js";

async function approvalsFor(postId: number) {
  return getDb().select().from(schema.approvals).where(eq(schema.approvals.postId, postId));
}

describe("art on approve", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
    art.has = false;
    art.order.length = 0;
    vi.mocked(makeArtForApproval).mockClear();
  });
  afterAll(closeDb);

  it("makes the art first, then approves, without waiting in the request", async () => {
    const { postId } = await seedPost();
    expect(await artNeededFirst(postId)).toBe(true);
    const res = await approveWithArt(postId, { via: "web" });
    expect(res).toEqual({ scheduled: [], artFirst: true });
    expect(imageWorkActive(postId)).toBe(true);
    // The event is written last, after the approval, so wait for it.
    await vi.waitFor(
      async () => expect(await getDb().select().from(schema.events).where(eq(schema.events.type, "post.approved_after_art"))).toHaveLength(1),
      { timeout: 10000 },
    );
    expect((await approvalsFor(postId)).length).toBeGreaterThan(0);
    expect(makeArtForApproval).toHaveBeenCalledWith(postId);
    expect(imageWorkActive(postId)).toBe(false);
  });

  it("refuses at once, before any art is paid for, when the approval would fail", async () => {
    const { postId } = await seedPost();
    await expect(approveWithArt(postId, { via: "web", platforms: ["linkedin"] })).rejects.toThrow(/blog/);
    expect(makeArtForApproval).not.toHaveBeenCalled();
    expect(imageWorkActive(postId)).toBe(false);
  });

  it("approves straight away when art exists or the setting makes it elsewhere", async () => {
    const { postId } = await seedPost();
    art.has = true;
    expect((await approveWithArt(postId, { via: "web" })).artFirst).toBe(false);
    expect((await approvalsFor(postId)).length).toBeGreaterThan(0);

    const second = await seedPost({ slug: "second-post" });
    art.has = false;
    await updateSetting("writing", { ...(await getSettings()).writing, art: "tap" });
    expect(await artNeededFirst(second.postId)).toBe(false);
    expect((await approveWithArt(second.postId, { via: "web" })).artFirst).toBe(false);
    expect(makeArtForApproval).not.toHaveBeenCalled();
  });
});
