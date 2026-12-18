/**
 * Blog publisher: one commit with the article file and its images, through the GitHub REST git data API.
 *
 * Verified 2026-12-15 against docs.github.com/en/rest: about-the-rest-api/api-versions (2026-03-10 is the latest;
 * none of its breaking changes touch the git data endpoints, file reads or repository permissions), git/refs,
 * git/blobs, git/trees, git/commits, repos/contents.
 *
 * API: GitHub REST, header X-GitHub-Api-Version: 2026-03-10, Accept: application/vnd.github+json.
 * One commit with several files needs the git data API; the contents API (PUT /contents/{path}) writes one file
 * per commit, so it is used only to read the existing article.
 * Endpoints used:
 *   GET   /repos/{owner}/{repo}/git/ref/heads/{branch}
 *   GET   /repos/{owner}/{repo}/git/commits/{commit_sha}
 *   GET   /repos/{owner}/{repo}/contents/{path}?ref={branch}   (refuse to overwrite a different article)
 *   POST  /repos/{owner}/{repo}/git/blobs                       {content, encoding: "base64"}
 *   POST  /repos/{owner}/{repo}/git/trees                       {base_tree, tree: [{path, mode, type, sha}]}
 *   POST  /repos/{owner}/{repo}/git/commits                     {message, tree, parents}
 *   PATCH /repos/{owner}/{repo}/git/refs/heads/{branch}         {sha, force: false}   <- the commit point
 *   GET   /repos/{owner}/{repo}                                 (check: permissions.push)
 * Not verified live: the github-authentication-token-expiration response header format used for token expiry
 * (parsed as "YYYY-MM-DD HH:MM:SS UTC" or with a numeric offset).
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getSecret } from "../lib/accounts.js";
import { sha256 } from "../lib/crypto.js";
import { getSettings } from "../lib/settings.js";
import { PLATFORM_LIMITS, countChars } from "../lib/text-rules.js";
import { blogAssetLocation, readAssetBytes } from "./assets.js";
import { HttpError, commitStep, http, pre } from "./http.js";
import { PublishError, type CheckResult, type PublishInput, type PublishPlan, type PublishResult, type Publisher } from "./types.js";
import { REDACTED_AUTH, articleUrl, fillTemplate, zonedDate } from "./util.js";

const API = "https://api.github.com";
const API_VERSION = "2026-03-10";

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": API_VERSION,
    "Content-Type": "application/json",
    "User-Agent": "postroom",
  };
}

const planHeaders = { ...REDACTED_AUTH, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION };

function yamlEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

/** Remove a leading frontmatter block: the template's frontmatter is the only one. */
function stripFrontmatter(md: string): string {
  return md.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/^\s+/, "");
}

type BlogFile = { path: string; content: Buffer; kind: string; assetId?: number; publicUrl?: string; mime: string };

/** The exact files of the commit. Exported for tests. */
export async function buildBlogFiles(input: PublishInput, opts: { readImages: boolean }): Promise<{
  files: BlogFile[];
  articlePath: string;
  articleText: string;
  url: string;
}> {
  const { post, settings } = input;
  const b = settings.blog;
  const siteUrl = b.siteUrl.replace(/\/+$/, "");
  const banner = input.assets.find((a) => a.kind === "banner");
  const bannerLoc = banner ? blogAssetLocation(settings, post.slug, banner) : undefined;
  let imagePath = "";
  if (bannerLoc) {
    try {
      imagePath = new URL(bannerLoc.publicUrl).pathname;
    } catch {
      imagePath = bannerLoc.publicUrl;
    }
  }
  const frontmatter = fillTemplate(b.frontmatterTemplate, {
    title: yamlEscape(post.title),
    description: yamlEscape(post.seoDescription),
    date: zonedDate(input.now),
    tags: post.tags.map((t) => `"${yamlEscape(t)}"`).join(", "),
    slug: post.slug,
    image: imagePath,
    siteUrl,
  });
  const articleText = `${frontmatter.replace(/\n*$/, "\n")}\n${stripFrontmatter(post.bodyMd).replace(/\s*$/, "\n")}`;
  const articlePath = fillTemplate(b.articlePathTemplate, { slug: post.slug, siteUrl });
  const files: BlogFile[] = [{ path: articlePath, content: Buffer.from(articleText, "utf8"), kind: "article", mime: "text/markdown" }];
  for (const a of input.assets) {
    const loc = blogAssetLocation(settings, post.slug, a);
    files.push({
      path: loc.repoPath,
      content: opts.readImages ? await readAssetBytes(a) : Buffer.alloc(0),
      kind: a.kind,
      assetId: a.id,
      publicUrl: loc.publicUrl,
      mime: a.mime,
    });
  }
  return { files, articlePath, articleText, url: articleUrl(settings, post) ?? `${siteUrl}/${post.slug}` };
}

/** Each path segment percent-encoded, slashes kept. */
function encodePath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

/** "2026-12-31 23:59:59 UTC" or "2026-12-31 23:59:59 +0400" -> Date. */
export function parseTokenExpiry(header: string | null): Date | undefined {
  if (!header) return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*(UTC|Z|[+-]\d{2}:?\d{2})?$/.exec(header.trim());
  if (!m) return undefined;
  let zone = m[3] ?? "Z";
  if (zone === "UTC") zone = "Z";
  else if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const d = new Date(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function repoParts(repo: string): { owner: string; name: string } | null {
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(repo.trim());
  return m ? { owner: m[1]!, name: m[2]! } : null;
}

function repoBase(repo: string): string {
  const p = repoParts(repo);
  if (!p) throw new PublishError(`blog repo "${repo}" is not in owner/name form`, "definite");
  return `${API}/repos/${p.owner}/${p.name}`;
}

export const blogGithub: Publisher = {
  platform: "blog",
  account: "github",

  async validate(input, { live }) {
    const problems: string[] = [];
    const { post, settings } = input;
    if (post.kind !== "article") problems.push("blog: post is social only and has no article");
    if (!post.title.trim()) problems.push("blog: title is empty");
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(post.slug)) problems.push(`blog: slug "${post.slug}" is not a clean url slug`);
    if (!stripFrontmatter(post.bodyMd).trim()) problems.push("blog: article body is empty");
    if (countChars(post.bodyMd) > PLATFORM_LIMITS.blog.maxChars) problems.push(`blog: article is longer than ${PLATFORM_LIMITS.blog.maxChars} characters`);
    if (!input.assets.some((a) => a.kind === "banner")) problems.push("blog: missing banner image");
    if (!repoParts(settings.blog.repo)) problems.push(`blog: repo "${settings.blog.repo}" is not in owner/name form`);
    if (!settings.blog.articlePathTemplate.includes("{slug}")) problems.push("blog: article path template has no {slug}");
    if (live) {
      const secret = await getSecret("github");
      if (!secret?.token) problems.push("blog: GitHub account is not connected (token missing)");
    }
    return problems;
  },

  async plan(input): Promise<PublishPlan> {
    const { files, articlePath, articleText, url } = await buildBlogFiles(input, { readImages: false });
    const base = repoBase(input.settings.blog.repo);
    const branch = input.settings.blog.branch;
    const steps = [
      { method: "GET", url: `${base}/git/ref/heads/${branch}`, headers: planHeaders },
      { method: "GET", url: `${base}/git/commits/<head commit sha>`, headers: planHeaders },
      { method: "GET", url: `${base}/contents/${articlePath}?ref=${branch}`, headers: planHeaders, note: "refuse if a different article exists at this path" },
      ...files.map((f) => ({
        method: "POST",
        url: `${base}/git/blobs`,
        headers: planHeaders,
        body:
          f.kind === "article"
            ? { encoding: "utf-8", content: articleText }
            : { encoding: "base64", content: `<${f.mime} ${input.assets.find((a) => a.id === f.assetId)?.sha256 ?? ""}>` },
        note: f.path,
      })),
      {
        method: "POST",
        url: `${base}/git/trees`,
        headers: planHeaders,
        body: { base_tree: "<head tree sha>", tree: files.map((f) => ({ path: f.path, mode: "100644", type: "blob", sha: "<blob sha>" })) },
      },
      {
        method: "POST",
        url: `${base}/git/commits`,
        headers: planHeaders,
        body: { message: `Publish article: ${input.post.title}`, tree: "<new tree sha>", parents: ["<head commit sha>"] },
      },
      { method: "PATCH", url: `${base}/git/refs/heads/${branch}`, headers: planHeaders, body: { sha: "<new commit sha>", force: false } },
    ];
    return {
      platform: "blog",
      steps,
      summary: {
        repo: input.settings.blog.repo,
        branch,
        url,
        files: files.map((f) => ({ path: f.path, kind: f.kind, publicUrl: f.publicUrl })),
      },
    };
  },

  async publish(input): Promise<PublishResult> {
    const secret = await getSecret("github");
    const token = typeof secret?.token === "string" ? secret.token : "";
    if (!token) throw new PublishError("GitHub token missing", "definite");
    const h = headers(token);
    const base = repoBase(input.settings.blog.repo);
    const branch = input.settings.blog.branch;
    const { files, articlePath, articleText, url } = await buildBlogFiles(input, { readImages: true });

    // Never overwrite a different article that already lives at this path.
    const existing = await pre("check existing article", async () => {
      try {
        const r = await http(`${base}/contents/${encodePath(articlePath)}?ref=${encodeURIComponent(branch)}`, { headers: h });
        const j = r.json as { content?: string; encoding?: string; sha?: string };
        return j.encoding === "base64" && j.content ? Buffer.from(j.content, "base64").toString("utf8") : "";
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) return null;
        throw err;
      }
    });
    if (existing !== null && existing !== articleText) {
      throw new PublishError(`an article already exists at ${articlePath}; change the slug or remove it first`, "definite");
    }

    let commitSha = existing === articleText ? "already-present" : "";
    for (let attempt = 1; attempt <= 2 && !commitSha; attempt++) {
      const headSha = await pre("read branch", async () => {
        const r = await http(`${base}/git/ref/heads/${encodePath(branch)}`, { headers: h });
        return (r.json as { object: { sha: string } }).object.sha;
      });
      const baseTree = await pre("read head commit", async () => {
        const r = await http(`${base}/git/commits/${headSha}`, { headers: h });
        return (r.json as { tree: { sha: string } }).tree.sha;
      });
      const tree: { path: string; mode: string; type: string; sha: string }[] = [];
      for (const f of files) {
        const blobSha = await pre(`upload ${f.path}`, async () => {
          const r = await http(`${base}/git/blobs`, {
            method: "POST",
            headers: h,
            body: JSON.stringify({ content: f.content.toString("base64"), encoding: "base64" }),
          });
          return (r.json as { sha: string }).sha;
        });
        tree.push({ path: f.path, mode: "100644", type: "blob", sha: blobSha });
      }
      const treeSha = await pre("create tree", async () => {
        const r = await http(`${base}/git/trees`, { method: "POST", headers: h, body: JSON.stringify({ base_tree: baseTree, tree }) });
        return (r.json as { sha: string }).sha;
      });
      const newCommit = await pre("create commit", async () => {
        const r = await http(`${base}/git/commits`, {
          method: "POST",
          headers: h,
          body: JSON.stringify({ message: `Publish article: ${input.post.title}`, tree: treeSha, parents: [headSha] }),
        });
        return (r.json as { sha: string }).sha;
      });
      try {
        await commitStep("update branch", () =>
          http(`${base}/git/refs/heads/${encodePath(branch)}`, { method: "PATCH", headers: h, body: JSON.stringify({ sha: newCommit, force: false }) }),
        );
        commitSha = newCommit;
      } catch (err) {
        // 422 = branch moved meanwhile (not a fast forward). Nothing changed, so rebuild once on the new head.
        const retryable = err instanceof PublishError && err.certainty === "definite" && /HTTP 422/.test(err.message);
        if (!retryable || attempt === 2) throw err;
      }
    }

    // Images are now served by the blog: record their public URLs for Instagram and Threads.
    for (const f of files) {
      if (f.assetId && f.publicUrl) {
        await getDb().update(schema.assets).set({ publicUrl: f.publicUrl }).where(eq(schema.assets.id, f.assetId));
      }
    }
    return {
      externalId: commitSha,
      url,
      raw: { commit: commitSha, files: files.map((f) => ({ path: f.path, sha256: sha256(f.content) })) },
    };
  },

  async check(): Promise<CheckResult> {
    const secret = await getSecret("github");
    const token = typeof secret?.token === "string" ? secret.token : "";
    if (!token) return { ok: false, detail: "GitHub token missing" };
    const settings = await getSettings();
    try {
      const r = await http(repoBase(settings.blog.repo), { headers: headers(token) });
      const perms = (r.json as { permissions?: { push?: boolean } }).permissions;
      const expiresAt = parseTokenExpiry(r.headers.get("github-authentication-token-expiration"));
      if (perms && perms.push === false) return { ok: false, detail: `token cannot push to ${settings.blog.repo}`, expiresAt };
      return { ok: true, detail: `can push to ${settings.blog.repo}`, expiresAt };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  },
};

/** Repo path of the article for this post (same template as publishing). */
export function blogArticlePath(settings: PublishInput["settings"], slug: string): string {
  return fillTemplate(settings.blog.articlePathTemplate, { slug, siteUrl: settings.blog.siteUrl.replace(/\/+$/, "") });
}

async function blogAuth(settings: PublishInput["settings"]) {
  const secret = await getSecret("github");
  const token = typeof secret?.token === "string" ? secret.token : "";
  if (!token) throw new Error("GitHub token missing");
  return { h: headers(token), base: repoBase(settings.blog.repo), branch: settings.blog.branch };
}

/** The live article: its full text (with frontmatter) and the body after the frontmatter. */
export async function blogReadLive(settings: PublishInput["settings"], slug: string): Promise<{ text: string; body: string; sha: string } | null> {
  const { h, base, branch } = await blogAuth(settings);
  try {
    const r = await http(`${base}/contents/${encodePath(blogArticlePath(settings, slug))}?ref=${encodeURIComponent(branch)}`, { headers: h });
    const j = r.json as { content?: string; encoding?: string; sha?: string };
    const text = j.encoding === "base64" && j.content ? Buffer.from(j.content, "base64").toString("utf8") : "";
    return { text, body: stripFrontmatter(text), sha: j.sha ?? "" };
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return null;
    throw err;
  }
}

/**
 * Replace the article body and keep its frontmatter (title, date, image) as published.
 * PUT /repos/{owner}/{repo}/contents/{path} {message, content, sha, branch}: one commit, refused if the file moved on.
 */
export async function blogEditLive(settings: PublishInput["settings"], slug: string, title: string, newBody: string): Promise<{ commit: string }> {
  const live = await blogReadLive(settings, slug);
  if (!live) throw new Error("the article is no longer in the blog repo");
  const m = /^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(live.text);
  const front = m ? m[0].replace(/\n*$/, "\n") : "";
  const text = `${front}${front ? "\n" : ""}${stripFrontmatter(newBody).replace(/\s*$/, "\n")}`;
  const { h, base, branch } = await blogAuth(settings);
  const r = await http(`${base}/contents/${encodePath(blogArticlePath(settings, slug))}`, {
    method: "PUT",
    headers: h,
    body: JSON.stringify({ message: `Edit article: ${title}`, content: Buffer.from(text, "utf8").toString("base64"), sha: live.sha, branch }),
  });
  return { commit: (r.json as { commit?: { sha?: string } }).commit?.sha ?? "" };
}

/**
 * Remove the article and the images it added, in one commit (git data API; a tree entry with sha null deletes
 * the path). Paths that are already gone are skipped.
 */
export async function blogDeleteLive(settings: PublishInput["settings"], slug: string, title: string, extraPaths: string[]): Promise<{ commit: string; removed: string[] }> {
  const { h, base, branch } = await blogAuth(settings);
  const wanted = [...new Set([blogArticlePath(settings, slug), ...extraPaths.filter((p) => typeof p === "string" && p && !p.includes(".."))])];
  const removed: string[] = [];
  for (const p of wanted) {
    try {
      await http(`${base}/contents/${encodePath(p)}?ref=${encodeURIComponent(branch)}`, { headers: h });
      removed.push(p);
    } catch (err) {
      if (!(err instanceof HttpError && err.status === 404)) throw err;
    }
  }
  if (!removed.length) return { commit: "", removed };
  const headSha = ((await http(`${base}/git/ref/heads/${encodePath(branch)}`, { headers: h })).json as { object: { sha: string } }).object.sha;
  const baseTree = ((await http(`${base}/git/commits/${headSha}`, { headers: h })).json as { tree: { sha: string } }).tree.sha;
  const tree = removed.map((path) => ({ path, mode: "100644", type: "blob", sha: null }));
  const treeSha = ((await http(`${base}/git/trees`, { method: "POST", headers: h, body: JSON.stringify({ base_tree: baseTree, tree }) })).json as { sha: string }).sha;
  const commit = ((await http(`${base}/git/commits`, { method: "POST", headers: h, body: JSON.stringify({ message: `Remove article: ${title}`, tree: treeSha, parents: [headSha] }) })).json as { sha: string }).sha;
  await http(`${base}/git/refs/heads/${encodePath(branch)}`, { method: "PATCH", headers: h, body: JSON.stringify({ sha: commit, force: false }) });
  return { commit, removed };
}
