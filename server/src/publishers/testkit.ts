/**
 * Test helpers for section D (no vitest import, so it type-checks with the app).
 * Seeds posts, variants and image files, and builds a recording fake fetch.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../config.js";
import { getDb, schema } from "../db/client.js";
import type { AssetKind, Platform } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import type { VariantExtras } from "../db/schema.js";

export type SeedOptions = {
  kind?: "article" | "social_only";
  status?: (typeof schema.posts.$inferSelect)["status"];
  platforms?: Platform[];
  bodies?: Partial<Record<Platform, string>>;
  extras?: Partial<Record<Platform, VariantExtras>>;
  mime?: string;
  carouselSlides?: number;
  slug?: string;
};

export async function seedPost(opts: SeedOptions = {}) {
  const db = getDb();
  const slug = opts.slug ?? "agents-on-a-homelab";
  const [post] = await db
    .insert(schema.posts)
    .values({
      kind: opts.kind ?? "article",
      title: 'Running "nine" agents on a homelab',
      slug,
      bodyMd: "# Intro\n\nI run nine agents on one box.\n",
      seoDescription: "How I run nine agents on a home server.",
      tags: ["agents", "homelab"],
      status: opts.status ?? "in_review",
    })
    .returning();
  const platforms = opts.platforms ?? ["blog", "linkedin", "x", "threads", "instagram"];
  const variantIds: Partial<Record<Platform, number>> = {};
  for (const p of platforms) {
    const [v] = await db
      .insert(schema.variants)
      .values({
        postId: post!.id,
        platform: p,
        body: opts.bodies?.[p] ?? `${p} post body about agents`,
        extras: opts.extras?.[p] ?? {},
      })
      .returning();
    variantIds[p] = v!.id;
  }
  const mime = opts.mime ?? "image/png";
  const kinds: { kind: AssetKind; position: number; width: number; height: number }[] = [
    { kind: "banner", position: 0, width: 1920, height: 1080 },
    { kind: "og", position: 0, width: 1200, height: 630 },
    { kind: "linkedin", position: 0, width: 1200, height: 627 },
    { kind: "x", position: 0, width: 1600, height: 900 },
    { kind: "portrait", position: 0, width: 1080, height: 1350 },
  ];
  for (let i = 0; i < (opts.carouselSlides ?? 0); i++) kinds.push({ kind: "carousel", position: i, width: 1080, height: 1350 });
  const dir = path.resolve(loadConfig().MEDIA_DIR, `posts/${post!.id}`);
  await mkdir(dir, { recursive: true });
  const assets = [];
  for (const k of kinds) {
    const bytes = Buffer.from(`fake-image-${post!.id}-${k.kind}-${k.position}`);
    const rel = `posts/${post!.id}/${k.kind}-${k.position}.${mime === "image/jpeg" ? "jpg" : "png"}`;
    await writeFile(path.resolve(loadConfig().MEDIA_DIR, rel), bytes);
    const [a] = await db
      .insert(schema.assets)
      .values({ postId: post!.id, kind: k.kind, position: k.position, path: rel, mime, width: k.width, height: k.height, sha256: sha256(bytes) })
      .returning();
    assets.push(a!);
  }
  return { postId: post!.id, post: post!, variantIds, assets };
}

export type FetchCall = { method: string; url: string; headers: Record<string, string>; body: unknown };
export type Route = {
  method?: string;
  match: RegExp | string;
  reply: (call: FetchCall, n: number) => Response | Promise<Response>;
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function headerObject(h: unknown): Record<string, string> {
  if (!h) return {};
  if (h instanceof Headers) return Object.fromEntries(h.entries());
  return { ...(h as Record<string, string>) };
}

function bodyOf(b: unknown): unknown {
  if (b === undefined || b === null) return undefined;
  if (typeof b === "string") {
    try {
      return JSON.parse(b);
    } catch {
      return b;
    }
  }
  if (b instanceof URLSearchParams) return Object.fromEntries(b.entries());
  if (b instanceof FormData) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of b.entries()) out[k] = typeof v === "string" ? v : `<blob ${(v as Blob).size} ${(v as Blob).type}>`;
    return out;
  }
  if (b instanceof Uint8Array) return `<bytes ${b.byteLength}>`;
  return String(b);
}

/** Recording fake fetch. Unmatched requests throw, so a test fails loudly on any unexpected call. */
export function mockFetch(routes: Route[]) {
  const calls: FetchCall[] = [];
  const counts = new Map<Route, number>();
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const call: FetchCall = { method: (init?.method ?? "GET").toUpperCase(), url, headers: headerObject(init?.headers), body: bodyOf(init?.body) };
    calls.push(call);
    const route = routes.find(
      (r) => (!r.method || r.method === call.method) && (typeof r.match === "string" ? url.includes(r.match) : r.match.test(url)),
    );
    if (!route) throw new Error(`unexpected fetch ${call.method} ${url}`);
    const n = (counts.get(route) ?? 0) + 1;
    counts.set(route, n);
    return route.reply(call, n);
  };
  return { fn, calls };
}
