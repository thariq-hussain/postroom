import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "../db/client.js";
import { setConfigForTests } from "../config.js";
import { resetTestDb } from "../test/db.js";
import { getAccount, saveAccount, setAccountStatus } from "./accounts.js";
import { fetchProfile, refreshProfile, refreshStaleProfiles, setProfileFetch } from "./profiles.js";

const TOKEN = "SECRETMARK-profile-token";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let root = "";
let calls: { url: string; auth?: string }[] = [];

function stub(routes: Record<string, () => Response>) {
  setProfileFetch(async (url, init) => {
    calls.push({ url, auth: init?.headers?.Authorization });
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    return key ? routes[key]!() : new Response("not found", { status: 404 });
  });
}
const json = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const png = () => new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });

beforeEach(async () => {
  await resetTestDb();
  root = await mkdtemp(path.join(os.tmpdir(), "postroom-profiles-"));
  setConfigForTests({ MEDIA_DIR: path.join(root, "media") });
  calls = [];
});
afterEach(async () => {
  setProfileFetch();
  await rm(root, { recursive: true, force: true });
});
afterAll(async () => {
  await closeDb();
});

describe("profiles", () => {
  it("reads the X name, handle and full size picture, and keeps the picture locally", async () => {
    stub({
      "https://api.x.com/2/users/me": json({ data: { name: "Alex Rivera", username: "by_alex", profile_image_url: "https://pbs.twimg.com/profile_images/1/me_normal.jpg" } }),
      "https://pbs.twimg.com/profile_images/1/me_400x400.jpg": png,
    });
    await saveAccount("x", { secret: { accessToken: TOKEN, refreshToken: "r", clientId: "c" } });
    await setAccountStatus("x", "expiring");
    expect(await refreshProfile("x")).toBe(true);
    const acc = (await getAccount("x"))!;
    expect(acc.meta).toMatchObject({ profileName: "Alex Rivera", username: "by_alex", avatar: "avatars/x.png" });
    expect(await readFile(path.join(root, "media", "avatars", "x.png"))).toEqual(PNG);
    // Saving the profile leaves status and the secret alone.
    expect(acc.status).toBe("expiring");
    expect(calls[0]!.auth).toBe(`Bearer ${TOKEN}`);
  });

  it("never fetches a picture from a host that isn't the platform's", async () => {
    stub({ "https://api.linkedin.com/v2/userinfo": json({ name: "Alex", picture: "https://evil.example.com/p.png" }) });
    await saveAccount("linkedin", { secret: { accessToken: TOKEN } });
    expect(await refreshProfile("linkedin")).toBe(true);
    expect((await getAccount("linkedin"))!.meta).toMatchObject({ profileName: "Alex" });
    expect((await getAccount("linkedin"))!.meta.avatar).toBeUndefined();
    expect(calls.map((c) => c.url)).toEqual(["https://api.linkedin.com/v2/userinfo"]);
  });

  it("skips a picture that isn't an image and replaces an older one", async () => {
    stub({
      "https://graph.threads.net/v1.0/me": json({ name: "T", username: "alex", threads_profile_picture_url: "https://scontent.cdninstagram.com/a.jpg" }),
      "https://scontent.cdninstagram.com/a.jpg": () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
    });
    await saveAccount("threads", { secret: { accessToken: TOKEN } });
    await refreshProfile("threads");
    expect((await getAccount("threads"))!.meta.avatar).toBeUndefined();
    stub({
      "https://graph.threads.net/v1.0/me": json({ username: "alex", threads_profile_picture_url: "https://scontent.cdninstagram.com/a.jpg" }),
      "https://scontent.cdninstagram.com/a.jpg": png,
    });
    await refreshProfile("threads");
    expect(await readdir(path.join(root, "media", "avatars"))).toEqual(["threads.png"]);
  });

  it("fails quietly when the platform says no, and doesn't change the account", async () => {
    stub({});
    await saveAccount("instagram", { secret: { accessToken: TOKEN }, meta: { username: "old" } });
    expect(await refreshProfile("instagram")).toBe(false);
    expect((await getAccount("instagram"))!.meta).toEqual({ username: "old" });
  });

  it("refreshes only profiles that are missing or over a week old", async () => {
    stub({ "https://api.linkedin.com/v2/userinfo": json({ name: "New name" }) });
    await saveAccount("linkedin", { secret: { accessToken: TOKEN }, meta: { profileAt: new Date().toISOString(), profileName: "Fresh" } });
    await refreshStaleProfiles();
    expect(calls).toHaveLength(0);
    await saveAccount("linkedin", { meta: { profileAt: new Date(Date.now() - 8 * 86_400_000).toISOString() } });
    await refreshStaleProfiles();
    expect((await getAccount("linkedin"))!.meta.profileName).toBe("New name");
  });

  it("uses Instagram's own profile call only for Instagram Login tokens", async () => {
    stub({});
    expect(await fetchProfile("instagram", TOKEN, { apiHost: "graph.facebook.com", username: "me" })).toEqual({ name: "", username: "me", pictureUrl: "" });
    expect(calls).toHaveLength(0);
  });
});
