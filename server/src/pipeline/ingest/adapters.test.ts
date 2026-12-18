import { describe, expect, it } from "vitest";
import { parseFeed } from "./rss.js";
import { parseRedditListing, redditTopUrl, subredditOf } from "./reddit.js";
import { hnFrontPageUrl, hnKeywordUrl, parseHnHits } from "./hn.js";
import { parseNewsApi } from "./newsapi.js";
import { githubSearchUrl, parseGithubSearch } from "./github.js";
import { extractReadable } from "./readable.js";
import { rssFixture } from "./testkit.js";

describe("rss", () => {
  it("parses RSS 2.0 items and strips HTML", async () => {
    const items = await parseFeed(
      rssFixture([{ title: "Claude ships &amp; more", link: "https://example.com/a?utm_source=rss", hoursAgo: 2, description: "<p>Hello <b>world</b></p>" }]),
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.title).toBe("Claude ships & more");
    expect(items[0]!.summary).toBe("Hello world");
    expect(items[0]!.publishedAt).toBeInstanceOf(Date);
  });

  it("parses Atom (GitHub releases)", async () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Release notes from ollama</title>
      <entry><id>tag:github.com,2008:Repository/1/v0.9.0</id><updated>${new Date().toISOString()}</updated>
      <link rel="alternate" type="text/html" href="https://github.com/ollama/ollama/releases/tag/v0.9.0"/>
      <title>v0.9.0</title><content type="html">&lt;p&gt;New models&lt;/p&gt;</content><author><name>jmorganca</name></author></entry></feed>`;
    const items = await parseFeed(xml);
    expect(items).toHaveLength(1);
    expect(items[0]!.url).toBe("https://github.com/ollama/ollama/releases/tag/v0.9.0");
    expect(items[0]!.title).toBe("v0.9.0");
    expect(items[0]!.summary).toContain("New models");
  });
});

describe("reddit", () => {
  const listing = {
    data: {
      children: [
        { data: { title: "Pinned rules", stickied: true, url: "https://reddit.com/x", score: 999 } },
        { data: { title: "Qwen 4 runs on a 3090", url: "https://example.com/qwen4", domain: "example.com", permalink: "/r/LocalLLaMA/comments/1/q/", score: 812, created_utc: Date.now() / 1000 - 3600, num_comments: 120 } },
        { data: { title: "My flowkit setup", is_self: true, selftext: "I run **flowkit** in Docker", domain: "self.flowkit", permalink: "/r/flowkit/comments/2/s/", score: 40, created_utc: Date.now() / 1000 } },
        { data: { title: "Low score", url: "https://example.com/low", domain: "example.com", score: 2 } },
      ],
    },
  };
  it("uses the linked URL for link posts and the permalink for self posts, reads score", () => {
    const items = parseRedditListing(listing, 10);
    expect(items.map((i) => i.url)).toEqual(["https://example.com/qwen4", "https://www.reddit.com/r/flowkit/comments/2/s/"]);
    expect(items[0]!.sourceScore).toBe(812);
    expect(items[1]!.summary).toContain("flowkit");
  });
  it("finds the subreddit and builds the top.json URL", () => {
    expect(subredditOf({ url: "https://www.reddit.com/r/LocalLLaMA/", config: {} })).toBe("LocalLLaMA");
    expect(subredditOf({ url: "", config: { subreddit: "r/homelab" } })).toBe("homelab");
    expect(redditTopUrl("flowkit")).toBe("https://www.reddit.com/r/flowkit/top.json?t=day&limit=25");
  });
});

describe("hn", () => {
  it("parses Algolia hits and falls back to the discussion URL", () => {
    const items = parseHnHits(
      {
        hits: [
          { objectID: "1", title: "Show HN: Local agents", url: "https://example.com/agents", points: 300, created_at: new Date().toISOString() },
          { objectID: "2", title: "Ask HN: Best homelab?", url: null, points: 80, story_text: "<p>What do you run?</p>", created_at_i: Math.floor(Date.now() / 1000) },
          { objectID: "3", title: "weak", url: "https://example.com/w", points: 3 },
        ],
      },
      10,
    );
    expect(items).toHaveLength(2);
    expect(items[0]!.sourceScore).toBe(300);
    expect(items[1]!.url).toBe("https://news.ycombinator.com/item?id=2");
    expect(items[1]!.summary).toBe("What do you run?");
  });
  it("builds URLs", () => {
    expect(hnFrontPageUrl()).toContain("tags=front_page");
    expect(decodeURIComponent(hnKeywordUrl("local llm", 100, 20))).toContain("created_at_i>100,points>=20");
  });
});

describe("newsapi", () => {
  it("parses articles, drops removed ones and the chars marker", () => {
    const items = parseNewsApi({
      status: "ok",
      articles: [
        { title: "[Removed]", url: "https://removed.example" },
        { title: "OpenAI ships agents SDK", url: "https://news.example/a", content: "Body text here [+1200 chars]", publishedAt: new Date().toISOString(), source: { name: "News" } },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]!.summary).toBe("Body text here");
  });
  it("throws on an error status", () => {
    expect(() => parseNewsApi({ status: "error", message: "apiKeyInvalid" })).toThrow(/apiKeyInvalid/);
  });
});

describe("github", () => {
  it("parses repo search results with stars as engagement", () => {
    const items = parseGithubSearch(
      {
        items: [
          { full_name: "acme/agent-kit", html_url: "https://github.com/acme/agent-kit", description: "Agents for flowkit", stargazers_count: 900, language: "TypeScript", topics: ["ai-agents"], created_at: new Date().toISOString(), pushed_at: new Date().toISOString(), owner: { login: "acme" } },
          { full_name: "x/tiny", html_url: "https://github.com/x/tiny", stargazers_count: 3 },
        ],
      },
      20,
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.title).toBe("acme/agent-kit: Agents for flowkit");
    expect(items[0]!.sourceScore).toBe(900);
    expect(decodeURIComponent(githubSearchUrl("llm", "2026-12-08"))).toContain("created:>2026-12-08 topic:llm");
  });
});

describe("readable", () => {
  it("extracts title and main text", () => {
    const para = "Local models are now fast enough for agents on a single GPU. ".repeat(12);
    const html = `<html><head><title>Fast local agents</title><meta name="description" content="desc"></head><body><nav>menu</nav><article><h1>Fast local agents</h1><p>${para}</p><p>${para}</p></article></body></html>`;
    const r = extractReadable(html);
    expect(r?.title).toBe("Fast local agents");
    expect(r?.text).toContain("Local models are now fast");
    expect(r!.text.length).toBeLessThanOrEqual(1500);
  });
});
