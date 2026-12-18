import type { schema } from "../db/client.js";
import type { AccountKind, Platform } from "../db/schema.js";
import type { Settings } from "../lib/settings.js";

export type PostRow = typeof schema.posts.$inferSelect;
export type VariantRow = typeof schema.variants.$inferSelect;
export type AssetRow = typeof schema.assets.$inferSelect;
export type PublicationRow = typeof schema.publications.$inferSelect;
export type NewsletterRow = typeof schema.newsletters.$inferSelect;

/** Metric fields a publisher can fill (ids and timestamps are set by pullMetrics). */
export type MetricRow = Omit<typeof schema.metrics.$inferInsert, "id" | "publicationId" | "capturedAt">;

/** Everything a social or blog publisher needs. Built by pipeline/publish.ts. */
export type PublishInput = {
  publicationId: number;
  platform: Platform;
  post: PostRow;
  variant: VariantRow;
  /** Exactly the assets covered by the approval hash, in send order. */
  assets: AssetRow[];
  /** Public article URL (null for social_only posts). Placeholders {url} / {link} in text are replaced with it. */
  link: string | null;
  settings: Settings;
  dryRun: boolean;
  /** When the publish runs (used for the blog date). */
  now: Date;
};

export type PublishResult = {
  externalId: string;
  url: string;
  raw: unknown;
  /** Problems after the post went live (e.g. first comment failed). Reported, never retried. */
  warnings?: string[];
};

/** One HTTP call as it would be sent. Never contains secrets (auth headers are written as [redacted]). */
export type PlannedStep = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  note?: string;
};

export type PublishPlan = {
  platform: Platform | "newsletter";
  /** Calls in order. Values not known before sending are shown as <placeholders>. */
  steps: PlannedStep[];
  /** Human readable summary: final texts, files, urls. */
  summary: Record<string, unknown>;
};

export type CheckResult = {
  ok: boolean;
  detail: string;
  expiresAt?: Date;
  /**
   * True when expiresAt is a short-lived access token that the publisher renews by itself with a stored
   * refresh token (X). Its expiry is then not a reason to warn; a failed renewal shows as ok: false.
   */
  renewable?: boolean;
};

export interface Publisher<I = PublishInput> {
  platform: Platform | "newsletter";
  /** Account kind holding the credentials. */
  account: AccountKind;
  /** Problems that block publishing. Account problems are only reported when live is true. */
  validate(input: I, opts: { live: boolean }): Promise<string[]>;
  /** Build the full request without any network call (dry run and audit). */
  plan(input: I): Promise<PublishPlan>;
  publish(input: I): Promise<PublishResult>;
  check?(): Promise<CheckResult>;
  metrics?(externalId: string): Promise<Partial<MetricRow>>;
}

/**
 * Thrown by publishers.
 * definite: the platform did not publish anything (safe to call it failed).
 * ambiguous: it may have published (timeout, lost response, partial thread). Never retried automatically.
 */
export class PublishError extends Error {
  constructor(
    message: string,
    public readonly certainty: "definite" | "ambiguous",
    public readonly detail?: unknown,
    public readonly partial?: { externalId?: string; url?: string },
  ) {
    super(message);
    this.name = "PublishError";
  }
}

/**
 * What can be done to a post that is already live. Notes are plain words for the app, shown when an action
 * is not possible (the platform does not allow it, or the account was connected in a way that does not).
 */
export type ManageCaps = { edit: boolean; delete: boolean; editNote?: string; deleteNote?: string };
