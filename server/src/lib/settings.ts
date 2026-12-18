import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client.js";

/**
 * All user-editable settings with defaults. Stored as one row per top-level key.
 * Read with getSettings(); write with updateSetting().
 */
export const SettingsSchema = z.object({
  profile: z
    .object({
      /** Shown on cards and in prompts. Set it in Settings > Profile. */
      name: z.string().default("Your Name"),
      oneLiner: z
        .string()
        .default(
          "Builds with AI and automation, and writes about what actually works. (Edit this in Settings > Profile.)",
        ),
      audience: z.string().default("Builders, automation engineers, technical founders and product people working with AI."),
      topics: z
        .array(z.object({ name: z.string(), weight: z.number().min(0).max(1), keywords: z.array(z.string()).default([]) }))
        .default([
          { name: "AI agents and multi-agent systems", weight: 1, keywords: ["agent", "agentic", "MCP", "tool use", "orchestration"] },
          { name: "Workflow automation", weight: 0.9, keywords: ["automation", "workflow", "Zapier", "Make"] },
          { name: "Self-hosted and local AI", weight: 0.9, keywords: ["Ollama", "local LLM", "vLLM", "self-hosted", "open weights"] },
          { name: "New AI models and tools for builders", weight: 0.8, keywords: ["Claude", "OpenAI", "Gemini", "release", "API"] },
          { name: "Homelab and infrastructure", weight: 0.6, keywords: ["Docker", "Kubernetes", "Tailscale", "homelab"] },
          { name: "Practical AI tips and how-tos", weight: 0.7, keywords: ["how to", "guide", "tips", "prompt"] },
        ]),
      avoid: z
        .array(z.string())
        .default(["gaming", "celebrity", "lifestyle", "crypto price moves", "politics", "your employer's confidential work"]),
      voiceRules: z
        .array(z.string())
        .default([
          "Write in first person as a builder who has tried things, not as a commentator.",
          "Plain, direct sentences. Short paragraphs.",
          "Concrete over abstract: name the tool, the number, the setup.",
          "Give one clear takeaway the reader can use today.",
          "Never use em dashes. Use commas, colons, parentheses or a new sentence.",
          "No hype words and no stock AI phrases.",
        ]),
      bannedPhrases: z
        .array(z.string())
        .default([
          "game-changer",
          "game changer",
          "delve",
          "in today's fast-paced",
          "landscape",
          "revolutionize",
          "unlock the power",
          "harness the power",
          "it's not just",
          "buckle up",
          "let's dive in",
          "dive into",
          "the future is here",
          "seamless",
          "elevate",
          "tapestry",
          "testament to",
          "in conclusion",
        ]),
      /** Your own projects, so drafts can mention them where they fit. Empty until you add some in Settings. */
      ownProjects: z.array(z.string()).default([]),
    })
    .prefault({}),
  /** Which model tier drafts and which one critiques. */
  writing: z
    .object({
      draftTier: z.enum(["fast", "writer", "flagship"]).default("flagship"),
      criticTier: z.enum(["fast", "writer", "flagship"]).default("flagship"),
      /** Read public Instagram posts shared to Postroom from their embed page (no account used). */
      readInstagram: z.boolean().default(true),
      /**
       * When background art (paid image generation) is made: "approve" makes it as you approve a post, "tap"
       * only when you tap Make art, "draft" while drafting (the old way). Cards use the plain design until then.
       */
      art: z.enum(["approve", "tap", "draft"]).default("approve"),
    })
    .prefault({}),
  /** Runtime flags set from Telegram (/pause) or the web, not preferences. */
  runtime: z.object({ paused: z.boolean().default(false) }).prefault({}),
  gates: z
    .object({
      pick: z.enum(["auto", "manual"]).default("auto"),
      pickAutoConfirmMinutes: z.number().default(30),
      draftReview: z.boolean().default(false),
      publishApproval: z.literal(true).default(true),
      newsletterApproval: z.literal(true).default(true),
    })
    .prefault({}),
  schedule: z
    .object({
      ingestCron: z.string().default("0 */2 * * *"),
      shortlistCron: z.string().default("30 6 * * 1-5"),
      newsletterCron: z.string().default("0 9 * * 5"),
      shortlistSize: z.number().default(3),
      minScoreToShortlist: z.number().default(55),
      slots: z
        .record(z.string(), z.array(z.string()))
        .default({ blog: ["09:00"], linkedin: ["09:30"], x: ["10:00", "18:00"], threads: ["12:30"], instagram: ["19:00"] }),
      /** Where the readers are, for suggested times. The default is a guess until the owner changes it. */
      audience: z
        .array(z.object({ tz: z.string(), label: z.string(), weight: z.number().min(0).max(1) }))
        .default([
          { tz: "America/New_York", label: "New York", weight: 0.4 },
          { tz: "Europe/London", label: "London", weight: 0.3 },
          { tz: "Asia/Kolkata", label: "India", weight: 0.3 },
        ]),
      audienceConfirmed: z.boolean().default(false),
      /** Local hours (app time zone, inclusive) that suggested times may use, so nothing is suggested in the middle of the night. */
      postingHours: z
        .object({ earliest: z.number().int().min(0).max(23).default(7), latest: z.number().int().min(0).max(23).default(22) })
        .prefault({}),
    })
    .prefault({}),
  platforms: z
    .object({
      enabled: z
        .record(z.string(), z.boolean())
        .default({ blog: true, linkedin: true, x: true, threads: true, instagram: true }),
      /** Per-platform real posting switch. Global DRY_RUN env overrides to dry. */
      live: z
        .record(z.string(), z.boolean())
        .default({ blog: false, linkedin: false, x: false, threads: false, instagram: false }),
      killSwitch: z.boolean().default(false),
    })
    .prefault({}),
  models: z
    .object({
      fast: z.object({ provider: z.string().default("anthropic"), model: z.string().default("claude-haiku-5-5") }).prefault({}),
      writer: z.object({ provider: z.string().default("anthropic"), model: z.string().default("claude-sonnet-5-5") }).prefault({}),
      flagship: z.object({ provider: z.string().default("anthropic"), model: z.string().default("claude-opus-5-5") }).prefault({}),
      embeddings: z.object({ provider: z.string().default("ollama"), model: z.string().default("nomic-embed-text") }).prefault({}),
      image: z.object({ provider: z.string().default("gemini"), model: z.string().default("gemini-nano-banana-3") }).prefault({}),
      search: z.object({ provider: z.string().default("anthropic") }).prefault({}),
      /** Where writing goes, in order, when the tier's provider is out of credit. Empty turns it off. */
      creditFallback: z.array(z.string()).default(["openai", "gemini"]),
      /** Where background art goes, in order, when the image provider refuses or fails. Empty turns it off. */
      imageFallback: z.array(z.string()).default(["openai", "gemini"]),
    })
    .prefault({}),
  budgets: z
    .object({
      dailyUsd: z.number().default(3),
      monthlyUsd: z.number().default(40),
    })
    .prefault({}),
  brand: z
    .object({
      background: z.string().default("#0E0F12"),
      foreground: z.string().default("#F4F1EA"),
      accent: z.string().default("#7CF2C2"),
      muted: z.string().default("#8A8F98"),
      fontFamily: z.string().default("Inter"),
      handle: z.string().default("example.com"),
      imageStyle: z
        .string()
        .default(
          "Minimal dark editorial illustration, soft volumetric light, subtle grain, one clear central subject, deep charcoal background with a mint green accent, no text, no logos, no people's faces",
        ),
      imageNever: z.array(z.string()).default(["text", "letters", "logos", "watermarks", "robots with glowing eyes", "brains"]),
      /** mix: each new art picks a different look (photo, collage, 3D, print...). house: always imageStyle. */
      imageVariety: z.enum(["mix", "house"]).default("mix"),
    })
    .prefault({}),
  blog: z
    .object({
      siteUrl: z.string().default("https://example.com"),
      repo: z.string().default("example-user/example-blog"),
      branch: z.string().default("main"),
      articlePathTemplate: z.string().default("content/articles/{slug}.md"),
      imagePathTemplate: z.string().default("public/images/{slug}.png"),
      articleUrlTemplate: z.string().default("{siteUrl}/articles/{slug}"),
      imageUrlTemplate: z.string().default("{siteUrl}/images/{slug}.png"),
      frontmatterTemplate: z
        .string()
        // A common static-site layout: title, description, a single-quoted date and the banner image. Change it to match yours.
        .default("---\ntitle: \"{title}\"\ndescription: \"{description}\"\ndate: '{date}'\nimage: /images/{slug}.png\n---\n"),
      waitForLiveMinutes: z.number().default(15),
    })
    .prefault({}),
  /** Phone notifications (Web Push). Each device also has its own per-type switches. */
  notifications: z
    .object({
      quietHours: z
        .object({
          enabled: z.boolean().default(true),
          /** Local time (app time zone), HH:MM. A window may cross midnight (22:00 to 07:00). */
          start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("22:00"),
          end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("07:00"),
        })
        .prefault({}),
      /** Failures still arrive during quiet hours, without sound. */
      urgentDuringQuiet: z.boolean().default(true),
      /**
       * A notification when a story scores in the top tier between shortlists (after each scoring run).
       * Held during quiet hours and sent on the first scoring run after them. Uses the shortlist switch per device.
       */
      strongStories: z
        .object({
          enabled: z.boolean().default(true),
          /** At most this many such notifications per local day (app time zone). */
          maxPerDay: z.number().int().min(1).max(12).default(4),
        })
        .prefault({}),
    })
    .prefault({}),
  newsletter: z
    .object({
      enabled: z.boolean().default(true),
      listIds: z.array(z.number()).default([]),
      fromEmail: z.string().default(""),
      name: z.string().default("The Weekly Digest"),
      /** Where "Send a test to me" goes. Tests never go anywhere else. Must be a Listmonk subscriber. */
      testEmail: z.string().default(""),
      /** The line above the signature at the end of each issue. */
      signoff: z.string().default("Reply to this email and it comes straight to me."),
      /** Name under the sign-off. Empty uses the first name in the profile. */
      signature: z.string().default(""),
    })
    .prefault({}),
});

export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsKey = keyof Settings;

export async function getSettings(): Promise<Settings> {
  const rows = await getDb().select().from(schema.settings);
  const raw: Record<string, unknown> = {};
  for (const r of rows) raw[r.key] = r.value;
  return SettingsSchema.parse(raw);
}

export async function updateSetting<K extends SettingsKey>(key: K, value: Settings[K]): Promise<Settings> {
  const parsed = SettingsSchema.shape[key].parse(value);
  await getDb()
    .insert(schema.settings)
    .values({ key, value: parsed })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value: parsed, updatedAt: new Date() } });
  return getSettings();
}

export async function getRawSetting(key: string): Promise<unknown> {
  const [row] = await getDb().select().from(schema.settings).where(eq(schema.settings.key, key));
  return row?.value;
}

/** Image models that were Postroom's own defaults before Nano Banana 3. */
const OLD_IMAGE_DEFAULTS = ["gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-2.5-flash-image"];

/**
 * One-time setting upgrades, run on boot. Each runs once (recorded under the "upgrades" key), so a model the owner picks
 * by hand afterwards stays picked.
 */
export async function applySettingUpgrades(): Promise<string[]> {
  const done = ((await getRawSetting("upgrades")) as string[] | undefined) ?? [];
  const applied: string[] = [];
  if (!done.includes("image-nano-banana-3")) {
    const raw = (await getRawSetting("models")) as { image?: { provider?: string; model?: string } } | undefined;
    if (raw?.image && raw.image.provider === "gemini" && OLD_IMAGE_DEFAULTS.includes(raw.image.model ?? "")) {
      const s = await getSettings();
      await updateSetting("models", { ...s.models, image: { provider: "gemini", model: "gemini-nano-banana-3" } });
    }
    applied.push("image-nano-banana-3");
  }
  if (applied.length) {
    const value = [...done, ...applied];
    await getDb()
      .insert(schema.settings)
      .values({ key: "upgrades", value })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt: new Date() } });
  }
  return applied;
}
