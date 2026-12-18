/**
 * Types for the Postroom HTTP API (docs/CONTRACTS.md, "HTTP API" table).
 * Field names are the Drizzle column names (camelCase) from server/src/db/schema.ts.
 * Dates arrive as ISO strings over JSON.
 */

export const PLATFORMS = ["blog", "linkedin", "x", "threads", "instagram"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const SOCIAL_PLATFORMS = ["linkedin", "x", "threads", "instagram"] as const;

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
 * content_changed: the post changed after it was approved; no_approval: the approval was taken back. Both need a
 * fresh approval, never Retry. blog_not_out: a social post of an article whose blog didn't go out.
 */
export type PublicationFailReason = "content_changed" | "no_approval" | "blog_not_out";

export const ASSET_KINDS = ["background_wide", "background_tall", "banner", "og", "linkedin", "x", "portrait", "carousel"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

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

export type ISODate = string;

export interface Source {
  id: number;
  kind: SourceKind;
  name: string;
  url: string;
  config: Record<string, unknown>;
  weight: number;
  enabled: boolean;
  lastFetchedAt: ISODate | null;
  lastError: string | null;
  consecutiveFailures: number;
  createdAt: ISODate;
}

export interface Item {
  id: number;
  sourceId: number | null;
  url: string;
  canonicalUrl: string;
  title: string;
  summary: string;
  author: string | null;
  publishedAt: ISODate | null;
  sourceScore: number | null;
  storyId: number | null;
  createdAt: ISODate;
  /** Joined from the source (null when the source was deleted). */
  sourceName?: string | null;
}

export interface Story {
  id: number;
  title: string;
  summary: string;
  score: number | null;
  scoreReason: string | null;
  angle: string | null;
  status: StoryStatus;
  topicTags: string[];
  sourceCount: number;
  firstSeenAt: ISODate;
  scoredAt: ISODate | null;
  pickedAt: ISODate | null;
  /** Exact phrases from summary to draw with a highlighter (shortlisted stories). */
  highlights?: string[];
  /** A picture from the source, drawn behind the top of the shortlist card. */
  imageUrl?: string | null;
}

export type StoryWithItems = Story & { items: Item[] };

export interface ResearchFact {
  claim: string;
  sourceUrl: string;
  quote?: string;
}

export interface Research {
  id: number;
  storyId: number | null;
  postId: number | null;
  brief: string;
  notes: string;
  facts: ResearchFact[];
  sources: { url: string; title?: string }[];
  createdAt: ISODate;
}

export interface QualityReport {
  overall: number;
  checks: { name: string; score: number; notes: string[] }[];
  hardFailures: string[];
}

export interface Post {
  id: number;
  storyId: number | null;
  kind: "article" | "social_only";
  seed: string | null;
  angle: string | null;
  title: string;
  slug: string;
  bodyMd: string;
  seoDescription: string;
  tags: string[];
  status: PostStatus;
  quality: QualityReport | null;
  version: number;
  error: string | null;
  createdAt: ISODate;
  updatedAt: ISODate;
}

/**
 * List shape from GET /posts and the dashboard desk: a post row without the body, plus the enabled
 * platforms. GET /posts also includes every publication with its latest metrics.
 */
export type PostSummary = Omit<Post, "bodyMd"> & {
  platforms: Platform[];
  publications?: PubSummary[];
  /** While drafting: how many steps are finished and the one running now. */
  progress?: { done: number; total: number; current: string | null } | null;
};

export type StepState = "pending" | "active" | "done" | "failed" | "skipped";

/** One step of a drafting run, from GET /posts/:id/progress. */
export interface DraftStep {
  key: string;
  label: string;
  state: StepState;
  detail: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface DraftProgress {
  status: PostStatus;
  steps: DraftStep[];
  /** Typical milliseconds per step key on this server, for the time left estimate. */
  typicalMs: Record<string, number>;
  /** Server time when this was read, to line up the live clock. */
  now: string;
}

export interface VariantExtras {
  firstComment?: string;
  thread?: string[];
  carousel?: { heading: string; body: string }[];
  hashtags?: string[];
}

export interface Variant {
  id: number;
  postId: number;
  platform: Platform;
  body: string;
  extras: VariantExtras;
  enabled: boolean;
  version: number;
  updatedAt: ISODate;
}

export interface Asset {
  id: number;
  postId: number;
  kind: AssetKind;
  position: number;
  path: string;
  mime: string;
  width: number;
  height: number;
  sha256: string;
  prompt: string | null;
  provider: string | null;
  publicUrl: string | null;
  selected: boolean;
  createdAt: ISODate;
}

export interface Approval {
  id: number;
  postId: number;
  platform: Platform | null;
  contentHash: string;
  approvedVia: "telegram" | "web";
  approvedAt: ISODate;
  revokedAt: ISODate | null;
}

export interface Publication {
  id: number;
  variantId: number;
  postId: number;
  platform: Platform;
  idempotencyKey: string;
  contentHash: string;
  status: PublicationStatus;
  runAt: ISODate | null;
  externalId: string | null;
  url: string | null;
  error: string | null;
  dryRun: boolean;
  /** Why it failed, when the app can act on it (failed rows only). */
  reason?: PublicationFailReason | null;
  attempts: number;
  publishedAt: ISODate | null;
  /** Set when the text was changed on the platform from the app. */
  liveText?: string | null;
  editedAt?: ISODate | null;
  deletedAt?: ISODate | null;
  createdAt: ISODate;
  /** Each step of publishing it, oldest first (at most 60). Older rows have none. */
  progress?: PubStep[] | null;
  /** The user cleared it from the queue. It stays on the post's page as a record. */
  clearedAt?: ISODate | null;
}

export type PubStepKind = "scheduled" | "wait" | "step" | "done" | "failed" | "unknown" | "info";

/** One line of a publication's progress. */
export interface PubStep {
  at: ISODate;
  label: string;
  kind: PubStepKind;
  /** Which try this was, from 1. */
  attempt?: number;
  /** The link, the error or the warning that goes with the line. */
  detail?: string;
  /** A wait line that repeated: when the wait started. */
  since?: ISODate;
}

/** What the app can do to a post that already went out. Notes say why an action is not possible. */
export interface ManageInfo {
  publicationId: number;
  platform: Platform;
  status: PublicationStatus;
  dryRun: boolean;
  caps: { edit: boolean; delete: boolean; editNote?: string; deleteNote?: string };
  blockedReason: string | null;
  text: string;
  maxChars: number;
  editedAt: ISODate | null;
  deletedAt: ISODate | null;
}

export interface MetricSnapshot {
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  reposts: number | null;
  clicks: number | null;
  capturedAt?: ISODate;
}

/**
 * Queue, dashboard and post rows for a publication, with the post title joined. The queue, GET /posts
 * and GET /posts/:id add the latest metrics; the post detail also has the hashes.
 */
export type PubSummary = Omit<Publication, "idempotencyKey" | "contentHash"> &
  Partial<Pick<Publication, "idempotencyKey" | "contentHash">> & {
    postTitle: string;
    metrics?: MetricSnapshot | null;
    /** The approval was revoked or replaced before it ran: not a failure, and not retryable. */
    cancelled?: boolean;
    /**
     * GET /posts/:id only: a queued (pending) row whose approved content no longer matches the post. It would fail at
     * its time, so the platform is offered for approval again rather than shown as queued.
     */
    stale?: boolean;
  };

export type PostDetail = Post & {
  variants: Variant[];
  assets: Asset[];
  research: Research | Research[] | null;
  approvals: Approval[];
  publications: PubSummary[];
  quality: QualityReport | null;
  /** New images started from the Images tab: working until they land or fail, then how it ended (kept 10 minutes). */
  imagesRun?: ImagesRun | null;
  /** A writer edit the user asked for: working until the new text lands or fails, then how it ended (kept 5 minutes). */
  editRun?: EditRun | null;
};

export interface EditRun {
  working: boolean;
  /** "all", "article" or a platform. */
  target: string;
  instruction: string;
  via: "web" | "telegram";
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface ImagesRun {
  working: boolean;
  startedAt: string;
  finishedAt?: string;
  /** New background images made (0 to 2). */
  made?: number;
  error?: string;
}

export interface Newsletter {
  id: number;
  weekStart: string;
  subject: string;
  preheader: string;
  bodyMd: string;
  status: "drafting" | "draft" | "approved" | "sent" | "failed" | "skipped";
  contentHash: string | null;
  externalId: string | null;
  error: string | null;
  approvedAt: ISODate | null;
  sentAt: ISODate | null;
  createdAt: ISODate;
  /** The lists this issue goes to. null means the lists in settings. */
  listIds: number[] | null;
  /** When it sends once approved. null means right away. */
  sendAt: ISODate | null;
}

export type NewsletterDetail = Newsletter & { html: string; issueNo: number };

// ---------- Listmonk audience and stats ----------

export interface NlList {
  id: number;
  name: string;
  type: "public" | "private";
  optin: "single" | "double";
  tags: string[];
  description: string;
  subscriberCount: number;
  confirmed: number;
  unconfirmed: number;
  unsubscribed: number;
  createdAt: ISODate | null;
}
export type NlListInput = Pick<NlList, "name" | "type" | "optin" | "tags" | "description">;

export type NlMembership = "confirmed" | "unconfirmed" | "unsubscribed";
export interface NlSubscriber {
  id: number;
  email: string;
  name: string;
  status: "enabled" | "disabled" | "blocklisted";
  lists: { id: number; name: string; status: NlMembership }[];
  createdAt: ISODate | null;
}
export type NlSubscriberDetail = NlSubscriber & {
  views: { subject: string; at: string }[];
  clicks: { url: string; at: string }[];
  /** False when Listmonk keeps opens and clicks without names. */
  tracked: boolean;
};
export type NlSubscriberStatus = NlMembership | "blocklisted";
export interface NlSubscriberPage {
  results: NlSubscriber[];
  total: number;
  page: number;
  perPage: number;
}

export interface NlCampaign {
  id: number;
  name: string;
  subject: string;
  status: string;
  lists: { id: number; name: string }[];
  toSend: number;
  sent: number;
  views: number;
  clicks: number;
  bounces: number;
  startedAt: ISODate | null;
  sendAt: ISODate | null;
  createdAt: ISODate | null;
  fromPostroom: boolean;
}
export interface CampaignAnalytics {
  campaign: NlCampaign;
  views: { at: string; count: number }[];
  clicks: { at: string; count: number }[];
  links: { url: string; count: number }[];
}
export interface AudienceOverview {
  subscribers: number;
  blocklisted: number;
  lists: NlList[];
  growth: { weekStart: string; joined: number }[];
  daily: { date: string; views: number; clicks: number }[];
}

/** Platforms that connect with a sign-in button (OAuth). */
export const OAUTH_PLATFORMS = ["linkedin", "x", "instagram", "threads", "google_analytics"] as const;
export type OAuthPlatform = (typeof OAUTH_PLATFORMS)[number];
/** GET /oauth/info: whether each platform's developer app is saved and the exact redirect URL to register. */
export type OAuthInfo = { platforms: { platform: OAuthPlatform; ready: boolean; redirectUri: string }[]; baseProblem: string };

export interface PublicAccount {
  kind: AccountKind;
  displayName: string;
  connected: boolean;
  meta: Record<string, unknown>;
  expiresAt: ISODate | null;
  status: "unset" | "ok" | "expiring" | "expired" | "error";
  lastCheckedAt: ISODate | null;
  lastError: string | null;
  /** True when the account renews its own short-lived access token (X), so expiresAt is not when it disconnects. */
  renews?: boolean;
}

export interface EventRow {
  id: number;
  at: ISODate;
  actor: "system" | "telegram" | "web";
  type: string;
  entity: string | null;
  entityId: number | null;
  data: unknown;
  level: "info" | "warn" | "error";
}

export type QueueHealth =
  | { state: "running"; ready: number; active: number; deferred: number; failed: number }
  | { state: "off" }
  | { state: "error"; detail: string };

export type BotState = "off" | "starting" | "running" | "error";

export interface Dashboard {
  /** inReview is the whole desk: posts in review first, then drafts still being written. */
  /** outThisWeek: posts with a real publication out in the last 7 days. views30d: views on real publications from the last 30 days. */
  today: { shortlist: Story[]; inReview: PostSummary[]; scheduled: PubSummary[]; newToday: number; outThisWeek?: number; views30d?: number };
  health: { queue: QueueHealth; bot: BotState; dryRun: boolean; killSwitch: boolean; paused: boolean };
  spend: { day: number; month: number; dailyBudget: number; monthlyBudget: number };
}

export interface PlatformStats {
  platform: string;
  posts?: number;
  impressions?: number;
  likes?: number;
  comments?: number;
  reposts?: number;
  clicks?: number;
}

export interface MetricPoint {
  capturedAt: ISODate;
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  reposts: number | null;
  clicks: number | null;
}

export interface ExtraStat {
  label: string;
  value: number;
  format?: "int" | "seconds" | "position";
}

export interface PlatformPerformance {
  publicationId: number;
  platform: string;
  status: string;
  url: string | null;
  publishedAt: ISODate | null;
  dryRun: boolean;
  latest: MetricPoint | null;
  history: MetricPoint[];
  extras: ExtraStat[];
  note: string | null;
}

export interface PostPerformance {
  postId: number;
  totals: { impressions: number; likes: number; comments: number; reposts: number; clicks: number; engagement: number; rate: number | null };
  platforms: PlatformPerformance[];
  lastCapturedAt: ISODate | null;
}

export interface TopPost {
  postId: number;
  title: string;
  slug?: string;
  impressions: number;
  likes: number;
  comments: number;
  reposts: number;
  clicks: number;
  engagement?: number;
  publishedAt: ISODate | null;
}

/** One day (YYYY-MM-DD, in the server's time zone) with published posts. Days without any are left out. */
export interface SeriesPoint {
  date: string;
  publications?: number;
  impressions: number;
  likes: number;
  comments: number;
  reposts: number;
  clicks: number;
  engagement?: number;
}

export interface Analytics {
  byPlatform: PlatformStats[];
  topPosts: TopPost[];
  series: SeriesPoint[];
}

/** GET /website: Search Console, Cloudflare and Vercel together. Every source may be off. */
export interface WebsiteSource {
  connected: boolean;
  ok: boolean;
  detail: string;
}
export interface SiteTotals {
  visitors: number;
  pageViews: number;
  requests: number;
  vercelViews: number;
  vercelVisitors: number;
  searchClicks: number;
  searchImpressions: number;
  searchCtr: number;
  searchPosition: number;
}
export type SiteDay = { date: string } & Omit<SiteTotals, "searchCtr" | "searchPosition">;
export interface SearchQueryRow {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}
export interface SearchPageRow {
  page: string;
  path: string;
  clicks: number;
  impressions: number;
  position: number;
  postId?: number;
}
export interface WebsiteReport {
  days: number;
  range: { start: string; end: string; prevStart: string; prevEnd: string };
  generatedAt: string;
  sources: {
    search_console: WebsiteSource & { site?: string };
    cloudflare: WebsiteSource & { zone?: string };
    vercel: WebsiteSource & { projects?: { name: string; pageViews: number; visitors: number; on: boolean }[] };
  };
  current: SiteTotals;
  previous: SiteTotals;
  series: SiteDay[];
  topQueries: SearchQueryRow[];
  topPages: SearchPageRow[];
  opportunities: SearchQueryRow[];
}

export interface Usage {
  byDay: { day: string; costUsd: number; inputTokens?: number; outputTokens?: number; images?: number; calls?: number }[];
  byPurpose: { purpose: string; costUsd: number; calls: number; models?: string[] }[];
  total: { costUsd: number; inputTokens: number; outputTokens: number; images: number; calls: number };
}

/** Result of testing one account's keys with a real, read-only call. */
/** POST /accounts/:kind/test. */
export interface AccountTestResult {
  ok: boolean;
  /** What the test saw, or why it failed. */
  detail?: string;
  /** Older servers put the failure reason here. */
  error?: string;
  /** No live call was possible (for example a kind with no read-only check); the key was only looked at. */
  skipped?: boolean;
  /** Meta fields the test filled in from the provider (for example a LinkedIn person URN). */
  filled?: string[];
}

export interface Paged<T> {
  items: T[];
  total: number;
}

export type ModelChoice = { provider: string; model: string };

export interface Settings {
  profile: {
    name: string;
    oneLiner: string;
    audience: string;
    topics: { name: string; weight: number; keywords: string[] }[];
    avoid: string[];
    voiceRules: string[];
    bannedPhrases: string[];
    ownProjects: string[];
  };
  gates: {
    pick: "auto" | "manual";
    pickAutoConfirmMinutes: number;
    draftReview: boolean;
    publishApproval: true;
    newsletterApproval: true;
  };
  schedule: {
    ingestCron: string;
    shortlistCron: string;
    newsletterCron: string;
    shortlistSize: number;
    minScoreToShortlist: number;
    slots: Record<string, string[]>;
    audience: { tz: string; label: string; weight: number }[];
    audienceConfirmed: boolean;
  };
  platforms: {
    enabled: Record<string, boolean>;
    live: Record<string, boolean>;
    killSwitch: boolean;
  };
  models: {
    fast: ModelChoice;
    writer: ModelChoice;
    flagship: ModelChoice;
    embeddings: ModelChoice;
    image: ModelChoice;
    search: { provider: string };
  };
  budgets: { dailyUsd: number; monthlyUsd: number };
  brand: {
    background: string;
    foreground: string;
    accent: string;
    muted: string;
    fontFamily: string;
    handle: string;
    imageStyle: string;
    imageNever: string[];
    /** mix: a different look for each new art. house: always imageStyle. */
    imageVariety?: "mix" | "house";
  };
  blog: {
    siteUrl: string;
    repo: string;
    branch: string;
    articlePathTemplate: string;
    imagePathTemplate: string;
    articleUrlTemplate: string;
    imageUrlTemplate: string;
    frontmatterTemplate: string;
    waitForLiveMinutes: number;
  };
  newsletter: { enabled: boolean; listIds: number[]; fromEmail: string; name: string; testEmail: string; signoff: string; signature: string };
  /** Which model tier drafts and which one critiques. */
  writing: { draftTier: "fast" | "writer" | "flagship"; criticTier: "fast" | "writer" | "flagship"; readInstagram?: boolean; art?: "approve" | "tap" | "draft" };
  /** Runtime flags (paused from Telegram or the web), not preferences. */
  runtime: { paused: boolean };
  /** Phone notifications: quiet hours (server time zone). Each device has its own per-type switches. */
  notifications: {
    quietHours: { enabled: boolean; start: string; end: string };
    /** Failures still arrive during quiet hours, without sound. */
    urgentDuringQuiet: boolean;
    /** A notification when a story scores in the top tier between shortlists. */
    strongStories: { enabled: boolean; maxPerDay: number };
  };
}

export const PUSH_TYPES = ["shortlist", "review", "report", "failure", "account", "newsletter", "general"] as const;
export type PushType = (typeof PUSH_TYPES)[number];

/** A phone or browser that gets notifications (never includes its push address or keys). */
export interface PushDevice {
  id: number;
  deviceName: string;
  userAgent: string;
  service: string;
  prefs: Partial<Record<PushType, boolean>>;
  createdAt: string;
  lastSentAt: string | null;
  lastError: string | null;
  failures: number;
}

export type SettingsKey = keyof Settings;

export type EditTarget = Platform | "article" | "all";
export type RunJob = "ingest" | "shortlist" | "newsletter";

export type SuggestedSlot = { at: string; score: number; source: "yours" | "research" | "blend"; reason: string };
export type SuggestedTimes = {
  postType: "news" | "analysis" | "evergreen";
  audience: { label: string; weight: number }[];
  audienceConfirmed: boolean;
  ownPosts: Record<Platform, number>;
  platforms: Partial<Record<Platform, SuggestedSlot[]>>;
};
