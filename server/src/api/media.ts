import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { and, eq, isNotNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { getDb, schema } from "../db/client.js";
import { loadConfig } from "../config.js";
import { mediaPath } from "../images/index.js";
import { isAuthenticated } from "./auth.js";

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".json": "application/json",
};

/**
 * A stored relative media path is safe when it is plain, already normalised and stays inside MEDIA_DIR.
 * mediaPath() does the containment check; this rejects odd spellings before touching the disk.
 */
export function safeRelativePath(rel: string): string | null {
  if (!rel || rel.length > 500 || rel.includes("\0") || rel.includes("\\")) return null;
  if (rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) return null;
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  if (path.posix.normalize(rel) !== rel) return null;
  return rel;
}

/**
 * GET /media/*: files under MEDIA_DIR. Public without a session only for files under media/public/
 * or files whose asset row has a publicUrl (platforms fetch those). Everything else needs a session.
 */
export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  app.get("/media/*", async (req, reply) => {
    const raw = (req.params as Record<string, string | undefined>)["*"] ?? "";
    const rel = safeRelativePath(raw);
    if (!rel) return reply.status(404).send({ error: "Not found" });
    let abs: string;
    try {
      abs = mediaPath(rel);
    } catch {
      return reply.status(404).send({ error: "Not found" });
    }
    const root = path.resolve(loadConfig().MEDIA_DIR);
    if (!abs.startsWith(root + path.sep)) return reply.status(404).send({ error: "Not found" });

    const isPublic = rel.startsWith("public/") || (await hasPublicAsset(rel));
    if (!isPublic && !(await isAuthenticated(req))) return reply.status(401).send({ error: "Please log in." });

    let info;
    try {
      info = await stat(abs);
    } catch {
      return reply.status(404).send({ error: "Not found" });
    }
    if (!info.isFile()) return reply.status(404).send({ error: "Not found" });

    const type = TYPES[path.extname(abs).toLowerCase()] ?? "application/octet-stream";
    reply
      .header("content-type", type)
      .header("content-length", info.size)
      .header("last-modified", info.mtime.toUTCString())
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .header("cache-control", isPublic ? "public, max-age=86400" : "private, max-age=3600");
    return reply.send(createReadStream(abs));
  });
}

async function hasPublicAsset(rel: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: schema.assets.id })
    .from(schema.assets)
    .where(and(eq(schema.assets.path, rel), isNotNull(schema.assets.publicUrl)))
    .limit(1);
  return Boolean(row);
}
