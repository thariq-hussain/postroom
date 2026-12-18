import type { schema } from "../../db/client.js";

export type SourceRow = typeof schema.sources.$inferSelect;

/** One normalized entry from any source, before it is stored in `items`. */
export type RawItem = {
  url: string;
  title: string;
  summary: string;
  author?: string | null;
  publishedAt?: Date | null;
  /** Engagement from the source (Reddit score, HN points, GitHub stars). */
  sourceScore?: number | null;
  raw?: Record<string, unknown>;
};

export type FetchFn = typeof fetch;

/** Adapter context: injectable fetch so tests never touch the network. */
export type AdapterContext = { fetch: FetchFn; now: Date };

export type Adapter = (source: SourceRow, ctx: AdapterContext) => Promise<RawItem[]>;

/** Thrown by an adapter that has nothing to do (for example NewsAPI without a key). Not a failure. */
export class SkipSourceError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "SkipSourceError";
  }
}

export function cfgString(source: SourceRow, key: string): string | undefined {
  const v = source.config?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export function cfgNumber(source: SourceRow, key: string): number | undefined {
  const v = source.config?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function cfgStrings(source: SourceRow, key: string): string[] | undefined {
  const v = source.config?.[key];
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
  return out.length ? out : undefined;
}
