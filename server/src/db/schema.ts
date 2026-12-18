import {
  boolean,
  customType,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const PLATFORMS = ["blog", "linkedin", "x", "threads", "instagram"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const SOURCE_KINDS = ["rss", "reddit", "hn", "newsapi", "email", "github", "manual"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const STORY_STATUSES = ["new", "shortlisted", "picked", "skipped", "drafted", "published", "archived"] as const;
export type StoryStatus = (typeof STORY_STATUSES)[number];

export const POST_STATUSES = [
  "drafting",
  "draft",
  "in_review",
  "approved",
  "scheduled",
  "publishing",
  "published",
  "partially_published",
  "failed",
  "skipped",
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const PUBLICATION_STATUSES = ["pending", "publishing", "published", "failed", "unknown", "deleted"] as const;
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

/**
 * One line of a publication's progress. kind: wait (it is waiting on something), step (doing something),
 * done (finished: published or dry run), failed, unknown (may or may not be live), info (anything else).
 */
export type PubStepKind = "scheduled" | "wait" | "step" | "done" | "failed" | "unknown" | "info";
export type PubStep = { at: string; label: string; kind: PubStepKind; attempt?: number; detail?: string; since?: string };

export const sources = pgTable("sources", {
  id: serial("id").primaryKey(),
  kind: text("kind").$type<SourceKind>().notNull(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  weight: real("weight").notNull().default(1),
  enabled: boolean("enabled").notNull().default(true),
  lastFetchedAt: ts("last_fetched_at"),
  lastError: text("last_error"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const stories = pgTable(
  "stories",
  {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    score: integer("score"),
    scoreReason: text("score_reason"),
    angle: text("angle"),
    status: text("status").$type<StoryStatus>().notNull().default("new"),
    topicTags: text("topic_tags").array().notNull().default([]),
    sourceCount: integer("source_count").notNull().default(1),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    scoredAt: ts("scored_at"),
    pickedAt: ts("picked_at"),
    /** Exact phrases from summary worth a highlighter, picked when the story is shortlisted. */
    highlights: text("highlights").array().notNull().default([]),
    /** When highlights were picked (also set when none were found), so a story is asked about once. */
    highlightedAt: ts("highlighted_at"),
    /** A picture from the source (its feed, Reddit preview or the page's og:image), shown behind the card's top. */
    imageUrl: text("image_url"),
    /** When a picture was looked for, so a story is looked up once. */
    imageCheckedAt: ts("image_checked_at"),
  },
  (t) => [index("stories_status_idx").on(t.status), index("stories_score_idx").on(t.score)],
);

export const items = pgTable(
  "items",
  {
    id: serial("id").primaryKey(),
    sourceId: integer("source_id").references(() => sources.id, { onDelete: "set null" }),
    url: text("url").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    author: text("author"),
    publishedAt: ts("published_at"),
    raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
    /** Engagement signal from the source when available (Reddit score, HN points). */
    sourceScore: integer("source_score"),
    embedding: real("embedding").array(),
    storyId: integer("story_id").references(() => stories.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("items_canonical_url_idx").on(t.canonicalUrl), index("items_story_idx").on(t.storyId)],
);

export type ResearchFact = { claim: string; sourceUrl: string; quote?: string };

export const research = pgTable("research", {
  id: serial("id").primaryKey(),
  storyId: integer("story_id").references(() => stories.id, { onDelete: "cascade" }),
  postId: integer("post_id"),
  brief: text("brief").notNull().default(""),
  notes: text("notes").notNull().default(""),
  facts: jsonb("facts").$type<ResearchFact[]>().notNull().default([]),
  sources: jsonb("sources").$type<{ url: string; title?: string }[]>().notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type QualityReport = {
  overall: number;
  checks: { name: string; score: number; notes: string[] }[];
  hardFailures: string[];
};

export const posts = pgTable(
  "posts",
  {
    id: serial("id").primaryKey(),
    storyId: integer("story_id").references(() => stories.id, { onDelete: "set null" }),
    kind: text("kind").$type<"article" | "social_only">().notNull().default("article"),
    /** Free text idea or URL when the post was started by hand. */
    seed: text("seed"),
    angle: text("angle"),
    title: text("title").notNull().default(""),
    slug: text("slug").notNull().default(""),
    bodyMd: text("body_md").notNull().default(""),
    seoDescription: text("seo_description").notNull().default(""),
    tags: text("tags").array().notNull().default([]),
    status: text("status").$type<PostStatus>().notNull().default("drafting"),
    quality: jsonb("quality").$type<QualityReport | null>(),
    version: integer("version").notNull().default(1),
    error: text("error"),
    /** Telegram message ids of the current review card, so it can be replaced. */
    reviewMessageIds: integer("review_message_ids").array().notNull().default([]),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("posts_status_idx").on(t.status)],
);

export type VariantExtras = {
  firstComment?: string;
  thread?: string[];
  carousel?: { heading: string; body: string }[];
  hashtags?: string[];
};

export const variants = pgTable(
  "variants",
  {
    id: serial("id").primaryKey(),
    postId: integer("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    platform: text("platform").$type<Platform>().notNull(),
    body: text("body").notNull().default(""),
    extras: jsonb("extras").$type<VariantExtras>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    version: integer("version").notNull().default(1),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("variants_post_platform_idx").on(t.postId, t.platform)],
);

export const STEP_STATES = ["pending", "active", "done", "failed", "skipped"] as const;
export type StepState = (typeof STEP_STATES)[number];

/** One row per pipeline step of a post's current drafting run, so the web view can show live progress. */
export const postSteps = pgTable(
  "post_steps",
  {
    id: serial("id").primaryKey(),
    postId: integer("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    position: integer("position").notNull().default(0),
    state: text("state").$type<StepState>().notNull().default("pending"),
    /** A short fact about the result, e.g. "12 sources" or "4-post thread". */
    detail: text("detail"),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
  },
  (t) => [uniqueIndex("post_steps_post_key_idx").on(t.postId, t.key)],
);

export const ASSET_KINDS = ["background_wide", "background_tall", "banner", "og", "linkedin", "x", "portrait", "carousel"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const assets = pgTable(
  "assets",
  {
    id: serial("id").primaryKey(),
    postId: integer("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<AssetKind>().notNull(),
    /** Order for carousel slides; 0 otherwise. */
    position: integer("position").notNull().default(0),
    /** Path relative to MEDIA_DIR. */
    path: text("path").notNull(),
    mime: text("mime").notNull().default("image/png"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    sha256: text("sha256").notNull(),
    prompt: text("prompt"),
    provider: text("provider"),
    /** Public URL once hosted (blog static or /media route). */
    publicUrl: text("public_url"),
    selected: boolean("selected").notNull().default(true),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("assets_post_idx").on(t.postId)],
);

export const approvals = pgTable("approvals", {
  id: serial("id").primaryKey(),
  postId: integer("post_id")
    .notNull()
    .references(() => posts.id, { onDelete: "cascade" }),
  /** null means every enabled platform. */
  platform: text("platform").$type<Platform | null>(),
  /** Hash of exactly what was approved (variant body + extras + selected assets). */
  contentHash: text("content_hash").notNull(),
  approvedVia: text("approved_via").$type<"telegram" | "web">().notNull(),
  approvedAt: ts("approved_at").notNull().defaultNow(),
  revokedAt: ts("revoked_at"),
});

export const publications = pgTable(
  "publications",
  {
    id: serial("id").primaryKey(),
    variantId: integer("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    postId: integer("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    platform: text("platform").$type<Platform>().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    contentHash: text("content_hash").notNull(),
    status: text("status").$type<PublicationStatus>().notNull().default("pending"),
    runAt: ts("run_at"),
    externalId: text("external_id"),
    url: text("url"),
    request: jsonb("request").$type<unknown>(),
    response: jsonb("response").$type<unknown>(),
    error: text("error"),
    dryRun: boolean("dry_run").notNull().default(true),
    attempts: integer("attempts").notNull().default(0),
    publishedAt: ts("published_at"),
    /** The text as it stands on the platform after an edit made from the app (null: as approved). */
    liveText: text("live_text"),
    editedAt: ts("edited_at"),
    deletedAt: ts("deleted_at"),
    /** What happened while it was being sent, step by step (newest last), for the app. */
    progress: jsonb("progress").$type<PubStep[]>(),
    /** The owner cleared it from the queue (a failed or unknown row they no longer want to act on). */
    clearedAt: ts("cleared_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("publications_idem_idx").on(t.idempotencyKey), index("publications_post_idx").on(t.postId)],
);

export const metrics = pgTable("metrics", {
  id: serial("id").primaryKey(),
  publicationId: integer("publication_id")
    .notNull()
    .references(() => publications.id, { onDelete: "cascade" }),
  capturedAt: ts("captured_at").notNull().defaultNow(),
  impressions: integer("impressions"),
  likes: integer("likes"),
  comments: integer("comments"),
  reposts: integer("reposts"),
  clicks: integer("clicks"),
  raw: jsonb("raw").$type<unknown>(),
});

export const newsletters = pgTable("newsletters", {
  id: serial("id").primaryKey(),
  weekStart: text("week_start").notNull(),
  subject: text("subject").notNull().default(""),
  preheader: text("preheader").notNull().default(""),
  bodyMd: text("body_md").notNull().default(""),
  status: text("status").$type<"drafting" | "draft" | "approved" | "sent" | "failed" | "skipped">().notNull().default("drafting"),
  contentHash: text("content_hash"),
  externalId: text("external_id"),
  error: text("error"),
  /** Listmonk lists for this issue. Null uses settings.newsletter.listIds. */
  listIds: integer("list_ids").array(),
  /** When to send after approval. Null sends right away. */
  sendAt: ts("send_at"),
  approvedAt: ts("approved_at"),
  sentAt: ts("sent_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const voiceSamples = pgTable("voice_samples", {
  id: serial("id").primaryKey(),
  origin: text("origin").$type<"blog" | "edit" | "manual" | "social">().notNull(),
  title: text("title"),
  text: text("text").notNull(),
  embedding: real("embedding").array(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const editEvents = pgTable("edit_events", {
  id: serial("id").primaryKey(),
  postId: integer("post_id").references(() => posts.id, { onDelete: "set null" }),
  platform: text("platform").$type<Platform | "article">(),
  instruction: text("instruction"),
  before: text("before").notNull(),
  after: text("after").notNull(),
  via: text("via").$type<"telegram" | "web">().notNull(),
  learned: boolean("learned").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const ACCOUNT_KINDS = [
  "anthropic",
  "openai",
  "gemini",
  "perplexity",
  "newsapi",
  "github",
  "linkedin",
  "x",
  "threads",
  "instagram",
  "listmonk",
  "reddit",
  "imap",
  "search_console",
  "cloudflare",
  "vercel",
  "linkedin_app",
  "x_app",
  "instagram_app",
  "threads_app",
  "google_analytics",
  "google_analytics_app",
  "brevo",
] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const accounts = pgTable(
  "accounts",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").$type<AccountKind>().notNull(),
    displayName: text("display_name").notNull().default(""),
    /** Encrypted JSON with tokens/keys. Never returned by the API. */
    secretEnc: bytea("secret_enc"),
    /** Non-secret settings, e.g. user id, page id, repo, list ids. */
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    expiresAt: ts("expires_at"),
    status: text("status").$type<"unset" | "ok" | "expiring" | "expired" | "error">().notNull().default("unset"),
    lastCheckedAt: ts("last_checked_at"),
    lastError: text("last_error"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("accounts_kind_idx").on(t.kind)],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const events = pgTable(
  "events",
  {
    id: serial("id").primaryKey(),
    at: ts("at").notNull().defaultNow(),
    actor: text("actor").$type<"system" | "telegram" | "web">().notNull(),
    type: text("type").notNull(),
    entity: text("entity"),
    entityId: integer("entity_id"),
    data: jsonb("data").$type<unknown>(),
    level: text("level").$type<"info" | "warn" | "error">().notNull().default("info"),
  },
  (t) => [index("events_at_idx").on(t.at), index("events_entity_idx").on(t.entity, t.entityId)],
);

export const usage = pgTable("usage", {
  id: serial("id").primaryKey(),
  at: ts("at").notNull().defaultNow(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  purpose: text("purpose").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  images: integer("images").notNull().default(0),
  costUsd: real("cost_usd").notNull().default(0),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
});

/** Notification kinds a phone can turn on or off one by one. */
export const PUSH_TYPES = ["shortlist", "review", "report", "failure", "account", "newsletter", "general"] as const;
export type PushType = (typeof PUSH_TYPES)[number];

/** Browsers and phones that receive Web Push notifications (one row per subscription endpoint). */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: serial("id").primaryKey(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** A name the owner can recognise, e.g. "Galaxy Z Fold (Chrome)". */
    deviceName: text("device_name").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    /** Per type on/off. Missing types count as on. */
    prefs: jsonb("prefs").$type<Partial<Record<PushType, boolean>>>().notNull().default({}),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSentAt: ts("last_sent_at"),
    lastError: text("last_error"),
    failures: integer("failures").notNull().default(0),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint)],
);
