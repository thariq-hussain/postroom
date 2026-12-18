import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { resetTestDb } from "../../test/db.js";
import { closeDb, getDb, schema } from "../../db/client.js";
import { JOBS, testEnqueued } from "../../jobs/queue.js";
import { planRun } from "../../lib/progress.js";
import { updateSetting, getSettings } from "../../lib/settings.js";
import { configureProviders } from "../../providers/registry.js";
import { fakeProviders } from "../../providers/fake.js";
import type { MediaInput } from "../../providers/types.js";
import { pickXVideo } from "../../publishers/x.js";
import { routedFetch } from "../ingest/testkit.js";
import { feedItemImage } from "../ingest/rss.js";
import { redditImage } from "../ingest/reddit.js";
import { findStoryImages, setStoryImageFetch, usableImage } from "../story-images.js";
import { cleanSharedUrl, instagramShortcode, parseShare, shareKind, xStatusId } from "./links.js";
import { parseInstagramEmbed, parseInstagramPage, readInstagram } from "./instagram.js";
import { parseRedditThread } from "./reddit.js";
import { createSharedPost, readSharedPost, setShareFetch } from "./index.js";

describe("share links", () => {
  it("finds the link in what Android shares and keeps the owner's words as a note", () => {
    expect(parseShare({ text: "Look at this https://www.instagram.com/reel/C0aFakeReel1/?igsh=abc123" })).toEqual({
      url: "https://www.instagram.com/reel/C0aFakeReel1/",
      kind: "instagram",
      note: "Look at this",
    });
    expect(parseShare({ url: "https://x.com/someone/status/1869000000000000001?s=46&t=xyz" }).url).toBe("https://x.com/someone/status/1869000000000000001");
    expect(parseShare({ text: "just an idea about agents" })).toEqual({ url: null, kind: null, note: "just an idea about agents" });
    expect(cleanSharedUrl("https://example.com/a?utm_source=x&id=4#top")).toBe("https://example.com/a?id=4");
  });

  it("tells the platforms apart and pulls out their ids", () => {
    expect(shareKind("https://old.reddit.com/r/LocalLLaMA/comments/abc123/x/")).toBe("reddit");
    expect(shareKind("https://twitter.com/a/status/1")).toBe("x");
    expect(shareKind("https://blog.example.com/post")).toBe("web");
    expect(xStatusId("https://x.com/i/web/status/1869000000000000001")).toBe("1869000000000000001");
    expect(instagramShortcode("https://www.instagram.com/someone/p/C0aFakeReel1/")).toBe("C0aFakeReel1");
    expect(instagramShortcode("https://www.instagram.com/reels/C9abcdEFG/")).toBe("C9abcdEFG");
    expect(instagramShortcode("https://www.instagram.com/someone/")).toBeNull();
  });
});

const ctxJson = JSON.stringify({
  context: {
    media: {
      shortcode: "C0aFakeReel1",
      is_video: true,
      video_url: "https://scontent.cdninstagram.com/v/reel.mp4?x=1",
      display_url: "https://scontent.cdninstagram.com/v/cover.jpg",
      owner: { username: "alex.builds" },
      edge_media_to_caption: { edges: [{ node: { text: "Shipping a local agent stack in 60 seconds" } }] },
    },
  },
});
const EMBED_HTML = `<html><body><script>window.__x = {"contextJSON":${JSON.stringify(ctxJson)}}</script><div class="Caption"><a class="CaptionUsername">alex.builds</a>short</div></body></html>`;

describe("instagram reader", () => {
  it("reads caption, owner, cover and video from the embed page", () => {
    const p = parseInstagramEmbed(EMBED_HTML, "C0aFakeReel1")!;
    expect(p.username).toBe("alex.builds");
    expect(p.caption).toBe("Shipping a local agent stack in 60 seconds");
    expect(p.images).toEqual(["https://scontent.cdninstagram.com/v/cover.jpg"]);
    expect(p.videos).toEqual(["https://scontent.cdninstagram.com/v/reel.mp4?x=1"]);
    expect(p.isVideo).toBe(true);
  });

  it("falls back to the caption in the post page's preview tags", () => {
    const html = `<meta property="og:description" content='120 likes, 4 comments - alex.builds on December 17, 2026: "Three tools I use daily"'><meta property="og:image" content="https://scontent.cdninstagram.com/p.jpg">`;
    const p = parseInstagramPage(html, "abcde")!;
    expect(p.username).toBe("alex.builds");
    expect(p.caption).toBe("Three tools I use daily");
    expect(p.images).toEqual(["https://scontent.cdninstagram.com/p.jpg"]);
  });

  it("reads the post through Jina's reader when Instagram turns the server away", async () => {
    const { fetch, calls } = routedFetch([
      { match: "https://www.instagram.com/", status: 429, body: "slow down", type: "text/html" },
      { match: "https://r.jina.ai/https://www.instagram.com/p/C0aFakeReel1/embed/captioned/", body: EMBED_HTML, type: "text/html" },
    ]);
    const p = (await readInstagram(fetch, "C0aFakeReel1"))!;
    expect(p.via).toBe("jina-embed");
    expect(p.videos).toHaveLength(1);
    expect(calls).toHaveLength(3);
    expect(await readInstagram(fetch, "C0aFakeReel1", { jina: false })).toBeNull();
  });

  it("keeps looking for a Reel's video when the first pages only show the cover", async () => {
    const coverOnly = `<html><body><div class="Caption"><a class="CaptionUsername">alex.builds</a>Reel caption</div><img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/v/cover.jpg"></body></html>`;
    const withVideo = `<html><body><div class="Caption"><a class="CaptionUsername">alex.builds</a>Reel caption</div><video src="https://scontent.cdninstagram.com/v/reel.mp4"></video></body></html>`;
    const { fetch } = routedFetch([
      { match: "https://www.instagram.com/p/", body: coverOnly, type: "text/html" },
      { match: "https://r.jina.ai/https://www.instagram.com/reel/", body: withVideo, type: "text/html" },
      { match: "https://r.jina.ai/", body: coverOnly, type: "text/html" },
    ]);
    const p = (await readInstagram(fetch, "DhClJe5y0Rv", { reel: true }))!;
    expect(p.isVideo).toBe(true);
    expect(p.videos).toEqual(["https://scontent.cdninstagram.com/v/reel.mp4"]);
    expect(p.caption).toContain("Reel caption");
  });

  it("returns nothing for an empty or private page", () => {
    expect(parseInstagramEmbed("<html><body>Sorry</body></html>", "x")).toBeNull();
  });
});

describe("reddit reader", () => {
  it("reads a gallery post with its top comments", () => {
    const p = parseRedditThread([
      {
        data: {
          children: [
            {
              data: {
                id: "abc123",
                title: "My homelab",
                subreddit: "homelab",
                author: "u1",
                selftext: "Specs below",
                url: "https://www.reddit.com/gallery/abc123",
                gallery_data: { items: [{ media_id: "m1" }, { media_id: "m2" }] },
                media_metadata: { m1: { s: { u: "https://preview.redd.it/a.jpg?w=1&amp;s=2" } }, m2: { s: { u: "https://preview.redd.it/b.jpg" } } },
              },
            },
          ],
        },
      },
      { data: { children: [{ data: { body: "Nice rack", stickied: false } }, { data: { body: "[deleted]" } }, { data: { body: "Mod note", stickied: true } }] } },
    ])!;
    expect(p.images).toEqual(["https://preview.redd.it/a.jpg?w=1&s=2", "https://preview.redd.it/b.jpg"]);
    expect(p.linkUrl).toBeNull();
    expect(p.topComments).toEqual(["Nice rack"]);
  });

  it("keeps the page a link post points to", () => {
    const p = parseRedditThread([{ data: { children: [{ data: { id: "x1", title: "T", url: "https://example.com/story", secure_media: { reddit_video: { fallback_url: "https://v.redd.it/z/DASH_720.mp4?source=fallback" } } } }] } }, {}])!;
    expect(p.linkUrl).toBe("https://example.com/story");
    expect(p.video).toBe("https://v.redd.it/z/DASH_720.mp4");
  });
});

describe("source pictures", () => {
  it("picks pictures from feeds, Reddit and X variants", () => {
    expect(feedItemImage({ enclosure: { url: "https://cdn.example.com/a.jpg", type: "image/jpeg" } } as never)).toBe("https://cdn.example.com/a.jpg");
    expect(feedItemImage({ content: '<p><img src="https://cdn.example.com/b.png"></p>' } as never)).toBe("https://cdn.example.com/b.png");
    expect(redditImage({ preview: { images: [{ source: { url: "https://preview.redd.it/c.jpg?a=1&amp;b=2" } }] } })).toBe("https://preview.redd.it/c.jpg?a=1&b=2");
    expect(redditImage({ thumbnail: "self" })).toBeNull();
    expect(usableImage("http://insecure.example.com/a.jpg")).toBeNull();
    expect(usableImage("https://example.com/pixel.gif")).toBeNull();
    expect(
      pickXVideo([
        { content_type: "video/mp4", bit_rate: 632000, url: "https://video.twimg.com/low.mp4" },
        { content_type: "video/mp4", bit_rate: 2176000, url: "https://video.twimg.com/mid.mp4" },
        { content_type: "video/mp4", bit_rate: 10368000, url: "https://video.twimg.com/high.mp4" },
        { content_type: "application/x-mpegURL", url: "https://video.twimg.com/pl.m3u8" },
      ]),
    ).toBe("https://video.twimg.com/mid.mp4");
  });
});

function withVision(answer = "A person at a desk explains a home server. On screen: 'Server'.") {
  const { providers } = fakeProviders();
  const seen: MediaInput[][] = [];
  configureProviders({
    ...providers,
    vision: {
      name: "gemini",
      async describe(req) {
        seen.push(req.media);
        return { text: answer, inputTokens: 1000, outputTokens: 80, model: "gemini-3.8-flash" };
      },
    },
  });
  return seen;
}

describe("sharing to Postroom", () => {
  beforeEach(async () => {
    await resetTestDb();
    testEnqueued.length = 0;
  });
  afterEach(() => {
    setShareFetch(undefined);
    setStoryImageFetch(undefined);
  });
  afterAll(closeDb);

  it("turns a shared Instagram reel into a story with its caption and what the video shows, then researches it", async () => {
    const seen = withVision();
    const { fetch, calls } = routedFetch([
      { match: "https://www.instagram.com/p/C0aFakeReel1/embed/captioned/", body: EMBED_HTML, type: "text/html" },
      { match: "https://scontent.cdninstagram.com/v/reel.mp4", body: "fake-mp4-bytes", type: "video/mp4" },
    ]);
    setShareFetch(fetch);

    const { postId, reused } = await createSharedPost({ text: "worth a post https://www.instagram.com/reel/C0aFakeReel1/?igsh=zz" });
    expect(reused).toBe(false);
    expect(testEnqueued.map((j) => j.name)).toEqual([JOBS.readShared]);

    // The same link again within minutes opens the same post.
    expect(await createSharedPost({ url: "https://www.instagram.com/reel/C0aFakeReel1/" })).toEqual({ postId, reused: true });

    await readSharedPost(postId);
    const db = getDb();
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
    const [story] = await db.select().from(schema.stories).where(eq(schema.stories.id, post!.storyId!));
    expect(story!.title).toBe("Shipping a local agent stack in 60 seconds");
    expect(story!.summary).toContain("Shared from @alex.builds on Instagram.");
    expect(story!.summary).toContain("explains a home server");
    expect(story!.summary).toContain("Note when sharing: worth a post");
    expect(story!.imageUrl).toBe("https://scontent.cdninstagram.com/v/cover.jpg");
    expect(seen[0]!.map((m) => m.mime)).toEqual(["video/mp4"]);
    expect(calls).not.toContain("https://www.instagram.com/p/C0aFakeReel1/");
    expect(testEnqueued.at(-1)!.name).toBe(JOBS.researchStory);

    const steps = await db.select().from(schema.postSteps).where(eq(schema.postSteps.postId, postId));
    expect(steps.find((s) => s.key === "read")!.state).toBe("done");

    // Research plans its own steps but keeps the finished read at the top.
    await planRun(postId, [{ key: "search", label: "Searching" }], { keep: ["read"] });
    const after = await db.select().from(schema.postSteps).where(eq(schema.postSteps.postId, postId)).orderBy(asc(schema.postSteps.position), asc(schema.postSteps.id));
    expect(after.map((s) => s.key)).toEqual(["read", "search"]);
  });

  it("skips Instagram when the owner turned reading it off, and stops the post if nothing else came with it", async () => {
    withVision();
    const s = await getSettings();
    await updateSetting("writing", { ...s.writing, readInstagram: false });
    setShareFetch(routedFetch([]).fetch);
    const { postId } = await createSharedPost({ url: "https://www.instagram.com/p/C0aFakeReel1/" });
    await readSharedPost(postId);
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("failed");
    expect(post!.error).toContain("Reading Instagram posts is off");
    expect(testEnqueued.map((j) => j.name)).not.toContain(JOBS.researchStory);
  });

  it("goes on with the owner's note when the link can't be read", async () => {
    withVision();
    setShareFetch(routedFetch([{ match: "https://blocked.example.com/", status: 403, body: "no", type: "text/html" }]).fetch);
    const { postId } = await createSharedPost({ text: "Write about why small teams ship faster https://blocked.example.com/essay" });
    await readSharedPost(postId);
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.status).toBe("drafting");
    const [story] = await getDb().select().from(schema.stories).where(eq(schema.stories.id, post!.storyId!));
    expect(story!.title).toBe("Write about why small teams ship faster");
    expect(testEnqueued.at(-1)!.name).toBe(JOBS.researchStory);
  });

  it("sends words alone straight to research", async () => {
    const { postId } = await createSharedPost({ text: "An idea: agents that file their own bug reports" });
    expect(testEnqueued.map((j) => j.name)).toEqual([JOBS.researchStory]);
    const [post] = await getDb().select().from(schema.posts).where(eq(schema.posts.id, postId));
    expect(post!.seed).toBe("An idea: agents that file their own bug reports");
    await expect(createSharedPost({ text: "  " })).rejects.toThrow("nothing was shared");
  });

  it("finds a picture for shortlisted stories once", async () => {
    const db = getDb();
    const [a] = await db.insert(schema.stories).values({ title: "A", score: 90, status: "shortlisted" }).returning();
    const [b] = await db.insert(schema.stories).values({ title: "B", score: 80, status: "shortlisted" }).returning();
    await db.insert(schema.items).values({ url: "https://a.example.com/1", canonicalUrl: "https://a.example.com/1", title: "A", summary: "", storyId: a!.id, publishedAt: new Date(), raw: { image: "https://a.example.com/pic.jpg" } });
    await db.insert(schema.items).values({ url: "https://b.example.com/1", canonicalUrl: "https://b.example.com/1", title: "B", summary: "", storyId: b!.id, publishedAt: new Date(), raw: {} });
    setStoryImageFetch(
      routedFetch([{ match: "https://b.example.com/1", body: `<html><head><title>B</title><meta property="og:image" content="https://b.example.com/og.png"></head><body><p>${"words ".repeat(80)}</p></body></html>`, type: "text/html" }]).fetch,
    );
    expect(await findStoryImages()).toEqual({ checked: 2, found: 2 });
    const rows = await db.select().from(schema.stories).orderBy(asc(schema.stories.id));
    expect(rows.map((r) => r.imageUrl)).toEqual(["https://a.example.com/pic.jpg", "https://b.example.com/og.png"]);
    expect(await findStoryImages()).toEqual({ checked: 0, found: 0 });
  });
});
