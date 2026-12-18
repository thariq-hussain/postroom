import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetTestDb } from "../test/db.js";
import { closeDb, getDb, schema } from "../db/client.js";
import { configureProviders } from "../providers/registry.js";
import { fakeProviders } from "../providers/fake.js";
import { draftNewsletter, localWeekStart, markdownToEmailHtml, parseIssue, renderNewsletterHtml, renderNewsletterText, weekRange } from "./newsletter.js";
import { SettingsSchema } from "../lib/settings.js";

const WEEK = "2026-12-07"; // a Monday

async function publishedPost(title: string, slug: string, at: Date, body = "Body text.") {
  const db = getDb();
  const [post] = await db.insert(schema.posts).values({ title, slug, bodyMd: body, seoDescription: `${title} in one line.`, status: "published" }).returning();
  const [variant] = await db.insert(schema.variants).values({ postId: post!.id, platform: "blog", body }).returning();
  await db.insert(schema.publications).values({
    variantId: variant!.id,
    postId: post!.id,
    platform: "blog",
    idempotencyKey: `blog-${post!.id}`,
    contentHash: "h",
    status: "published",
    url: `https://example.com/articles/${slug}`,
    publishedAt: at,
  });
  return post!.id;
}

describe("newsletter", () => {
  beforeEach(resetTestDb);
  afterAll(closeDb);

  it("computes local weeks (UTC+4 when TZ is pinned)", () => {
    // Sunday 21:00 UTC is Monday 01:00 at UTC+4.
    expect(localWeekStart(new Date("2026-12-13T21:00:00Z"))).toBe("2026-12-14");
    expect(localWeekStart(new Date("2026-12-13T19:00:00Z"))).toBe("2026-12-07");
    const r = weekRange("2026-12-10");
    expect(r.weekStart).toBe(WEEK);
    expect(r.start.toISOString()).toBe("2026-12-06T20:00:00.000Z");
    expect(r.end.toISOString()).toBe("2026-12-13T20:00:00.000Z");
    // A zone with daylight saving: the week that starts it is an hour shorter.
    const ny = weekRange("2026-03-04", "America/New_York");
    expect(ny.weekStart).toBe("2026-03-02");
    expect(ny.start.toISOString()).toBe("2026-03-02T05:00:00.000Z");
    expect(ny.end.toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });

  it("returns null and records an event when nothing was published", async () => {
    const { providers, calls } = fakeProviders();
    configureProviders(providers);
    // Published the week before: must not count.
    await publishedPost("Old post", "old-post", new Date("2026-12-06T19:00:00Z"));
    expect(await draftNewsletter(WEEK)).toBeNull();
    expect(calls).toHaveLength(0);
    const events = await getDb().select().from(schema.events).where(eq(schema.events.type, "newsletter.skipped"));
    expect(events).toHaveLength(1);
    expect(await getDb().select().from(schema.newsletters)).toHaveLength(0);
  });

  it("drafts an issue with sections, quick links and no em dashes", async () => {
    const db = getDb();
    const p1 = await publishedPost("Agent Kit 2", "agent-kit-2", new Date("2026-12-08T06:00:00Z"), "I tried it on my own server.");
    const [story] = await db.insert(schema.stories).values({ title: "Local model news", summary: "A new open model.", score: 90, firstSeenAt: new Date("2026-12-09T08:00:00Z") }).returning();
    await db.insert(schema.items).values({ url: "https://news.example.com/model", canonicalUrl: "https://news.example.com/model", title: "Model", storyId: story!.id });

    const { providers, calls } = fakeProviders((req) =>
      req.purpose === "newsletter"
        ? JSON.stringify({
            subject: "This week — agents and models",
            preheader: "One post, one build note",
            intro: "Short week — one good post.",
            sections: [{ postId: p1, blurb: "What changed in Agent Kit 2." }],
            buildNote: "The server got a new drive.",
          })
        : "{}",
    );
    configureProviders(providers);
    const id = await draftNewsletter(WEEK);
    expect(id).not.toBeNull();
    const [n] = await db.select().from(schema.newsletters).where(eq(schema.newsletters.id, id!));
    expect(n!.weekStart).toBe(WEEK);
    expect(n!.status).toBe("draft");
    expect(n!.subject).toBe("This week, agents and models");
    expect(n!.bodyMd).not.toContain("—");
    expect(n!.bodyMd).toContain("## Agent Kit 2");
    expect(n!.bodyMd).toContain("[Read the post](https://example.com/articles/agent-kit-2)");
    expect(n!.bodyMd).toContain("## Quick links\n\n- [Local model news](https://news.example.com/model)");
    expect(n!.bodyMd).toContain("## Build notes");
    expect(calls[0]!.messages[0]!.content).toContain("Things the author built or tried");

    // Redrafting the same week updates the same row.
    expect(await draftNewsletter(WEEK)).toBe(id);
    expect(await db.select().from(schema.newsletters)).toHaveLength(1);

    const html = renderNewsletterHtml(n!);
    expect(html).toContain('<a href="https://example.com/articles/agent-kit-2"');
    expect(html).toContain("max-width:600px");
    // Front page: cobalt masthead, highlighter tag, the first post as the lead with a button.
    expect(html).toContain("background-color:#2340FF;border-radius:28px");
    expect(html).toContain("#E4FF3B");
    expect(html).toContain("The lead");
    expect(html).toContain("Agent Kit 2");
    expect(html).toContain("Worth your time");
    expect(html).toContain("news.example.com");
    expect(html).toContain("The Weekly Digest");
    // Listmonk fills in each subscriber's unsubscribe link; the footer says why they get the email.
    expect(html).toContain('<a href="{{ UnsubscribeURL }}"');
    expect(html).toContain('<a href="{{ ManageURL }}"');
    expect(html).toContain('<a href="{{ MessageURL }}"');
    expect(html).toContain("because you subscribed");
    const text = renderNewsletterText(n!);
    expect(text).toContain("https://example.com/articles/agent-kit-2");
    expect(text).toContain("Unsubscribe: {{ UnsubscribeURL }}");
    expect(text).not.toContain("<");
  });

  it("skips the build notes when the material has none", async () => {
    const p1 = await publishedPost("Plain post", "plain-post", new Date("2026-12-08T06:00:00Z"), "Nothing about hardware here.");
    const { providers } = fakeProviders(() =>
      JSON.stringify({ subject: "S", preheader: "P", intro: "Hi.", sections: [{ postId: p1, blurb: "B." }], buildNote: "Invented note." }),
    );
    configureProviders(providers);
    const id = await draftNewsletter(WEEK);
    const [n] = await getDb().select().from(schema.newsletters).where(eq(schema.newsletters.id, id!));
    expect(n!.bodyMd).not.toContain("Build notes");
  });

  it("front page splits the issue into lead, more posts, links and the build notes", () => {
    const md = [
      "Short intro with {{ braces }}.",
      "## First post\n\nLead blurb.\n\n[Read the post](https://a.example/one)",
      "## Second post\n\nSecond blurb.\n\n[Read the post](https://a.example/two)",
      "## Third post\n\nThird blurb.",
      "## Quick links\n\n- [A link](https://b.example/x?y=1&z=\"2) why it matters\n- [Another](https://www.c.example/)",
      "## Build notes\n\nThe fan is quieter.",
    ].join("\n\n");
    const parsed = parseIssue(md);
    expect(parsed.intro).toBe("Short intro with {{ braces }}.");
    expect(parsed.sections.map((s) => s.kind)).toEqual(["story", "story", "story", "links", "notes"]);
    expect(parsed.sections[0]).toMatchObject({ title: "First post", bodyMd: "Lead blurb.", cta: { label: "Read the post", url: "https://a.example/one" } });
    expect(parsed.sections[2]).toMatchObject({ cta: null });
    expect(parsed.sections[3]).toMatchObject({ links: [{ label: "A link", note: "why it matters" }, { label: "Another" }] });

    const html = renderNewsletterHtml({ subject: "Issue {{ x }}", preheader: "pre", bodyMd: md, weekStart: "2026-12-07" }, { issueNo: 51 });
    expect(html).toContain("Week of 7 Dec 2026");
    expect(html).toContain("No. 51");
    expect(html).toContain("3 posts &middot; 2 links");
    expect(html).toContain("Also this week");
    expect(html).toContain('class="fp-col"');
    expect(html).toContain("Build notes");
    expect(html).toContain("c.example");
    // Quotes in a link can't break out of the attribute, and template braces are printed, not run.
    expect(html).not.toContain('z="2');
    expect(html).toContain('{{ "{{" }} braces {{ "}}" }}');
    expect(html).not.toMatch(/—/);
  });

  it("markdown subset escapes HTML and only links http(s)", () => {
    const brand = SettingsSchema.parse({}).brand;
    const html = markdownToEmailHtml("# Title\n\nHello <script>x</script> **bold** [ok](https://a.example/?a=1&b=2) [bad](javascript:alert(1))\n\n1. one\n2. two", brand);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('href="https://a.example/?a=1&amp;b=2"');
    expect(html).not.toContain('href="javascript');
    expect(html).toContain("<ol");
    expect(html).toContain("<h1");
  });
});
