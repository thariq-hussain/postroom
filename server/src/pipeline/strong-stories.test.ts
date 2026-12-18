import { createECDH, randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb, TEST_DATABASE_URL } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { setConfigForTests } from "../config.js";
import { getSettings, updateSetting } from "../lib/settings.js";
import { setPushTransport, type PushRequest } from "../push/send.js";
import { alertStrongStories } from "./strong-stories.js";

/** 12:00 and 23:00 local time (TZ is pinned to UTC+4 in vitest.config.ts). */
const NOON = new Date("2026-12-15T08:00:00Z");
const NIGHT = new Date("2026-12-15T19:00:00Z");

let sent: PushRequest[] = [];

async function addDevice(prefs: Record<string, boolean> = {}) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  await getDb()
    .insert(schema.pushSubscriptions)
    .values({
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(6).toString("hex")}`,
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
      deviceName: "Fold",
      prefs,
    });
}

async function story(title: string, score: number, opts: { scoredAt?: Date; status?: (typeof schema.stories.$inferInsert)["status"] } = {}) {
  const [s] = await getDb()
    .insert(schema.stories)
    .values({ title, score, status: opts.status ?? "new", scoredAt: opts.scoredAt ?? new Date(NOON.getTime() - 30 * 60_000), firstSeenAt: new Date(NOON.getTime() - 3600_000) })
    .returning();
  return s!.id;
}

async function alertedEvents() {
  return getDb().select().from(schema.events).where(eq(schema.events.type, "story.alerted"));
}

async function setStrong(p: { enabled?: boolean; maxPerDay?: number }) {
  const n = (await getSettings()).notifications;
  await updateSetting("notifications", { ...n, strongStories: { ...n.strongStories, ...p } });
}

describe("strong story alert", () => {
  beforeEach(async () => {
    await resetTestDb();
    setConfigForTests({ DATABASE_URL: TEST_DATABASE_URL, ADMIN_PASSWORD: "x" });
    sent = [];
    setPushTransport(async (req) => {
      sent.push(req);
      return { status: 201 };
    });
    // Low scores so the top line sits at its 85 cap.
    for (let i = 0; i < 9; i++) await story(`Filler ${i}`, 30, { scoredAt: new Date(NOON.getTime() - 3 * 86_400_000) });
  });
  afterAll(async () => {
    setPushTransport(undefined);
    await closeDb();
  });

  it("sends one notification for a fresh top story and only once", async () => {
    await addDevice();
    const id = await story("Agents learn to file their own bugs", 88);
    const out = await alertStrongStories(NOON);
    expect(out).toEqual({ status: "sent", storyIds: [id] });
    expect(sent).toHaveLength(1);
    expect(await alertedEvents()).toHaveLength(1);

    expect(await alertStrongStories(NOON)).toEqual({ status: "none" });
    expect(sent).toHaveLength(1);
  });

  it("bundles several stories into one notification", async () => {
    await addDevice();
    const a = await story("First", 90);
    const b = await story("Second", 86);
    const out = await alertStrongStories(NOON);
    expect(out).toEqual({ status: "sent", storyIds: [a, b] });
    expect(sent).toHaveLength(1);
  });

  it("ignores stories that are shortlisted, below the line or scored over a day ago", async () => {
    await addDevice();
    await story("Already on the shortlist", 95, { status: "shortlisted" });
    await story("Good but not top", 70);
    await story("Old news", 95, { scoredAt: new Date(NOON.getTime() - 30 * 3600_000) });
    expect(await alertStrongStories(NOON)).toEqual({ status: "none" });
    expect(sent).toHaveLength(0);
  });

  it("holds during quiet hours and sends on the first run after", async () => {
    await addDevice();
    const n = (await getSettings()).notifications;
    await updateSetting("notifications", { ...n, quietHours: { enabled: true, start: "22:00", end: "07:00" } });
    const id = await story("Late night launch", 92, { scoredAt: new Date(NIGHT.getTime() - 10 * 60_000) });
    expect(await alertStrongStories(NIGHT)).toEqual({ status: "quiet" });
    expect(sent).toHaveLength(0);
    expect(await alertedEvents()).toHaveLength(0);

    const morning = new Date(NIGHT.getTime() + 10 * 3600_000);
    expect(await alertStrongStories(morning)).toEqual({ status: "sent", storyIds: [id] });
    expect(sent).toHaveLength(1);
  });

  it("stops at the daily limit", async () => {
    await addDevice();
    await setStrong({ maxPerDay: 1 });
    await story("One", 90);
    expect((await alertStrongStories(NOON)).status).toBe("sent");
    await story("Two", 91);
    expect(await alertStrongStories(new Date(NOON.getTime() + 60_000))).toEqual({ status: "daily_limit" });
    expect(sent).toHaveLength(1);
  });

  it("does nothing when turned off", async () => {
    await addDevice();
    await setStrong({ enabled: false });
    await story("Strong", 90);
    expect(await alertStrongStories(NOON)).toEqual({ status: "off" });
    expect(sent).toHaveLength(0);
  });

  it("respects the shortlist switch on the device and does not keep retrying", async () => {
    await addDevice({ shortlist: false });
    await story("Strong", 90);
    expect((await alertStrongStories(NOON)).status).toBe("sent");
    expect(sent).toHaveLength(0);
    expect(await alertStrongStories(NOON)).toEqual({ status: "none" });
  });

  it("leaves stories unmarked when no device is subscribed", async () => {
    await story("Strong", 90);
    expect(await alertStrongStories(NOON)).toEqual({ status: "no_devices" });
    expect(await alertedEvents()).toHaveLength(0);
  });
});
