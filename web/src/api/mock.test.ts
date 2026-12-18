import { beforeEach, describe, expect, it } from "vitest";
import { mockRequest, resetMock } from "./mock";
import type { Dashboard, Post, PostDetail, PubSummary, Usage } from "./types";

describe("demo API", () => {
  beforeEach(() => resetMock());

  it("revokes approval when an approved post is edited", async () => {
    await mockRequest("POST", "/posts/42/approve", {});
    let post = await mockRequest<PostDetail>("GET", "/posts/42");
    expect(post.approvals.some((a) => !a.revokedAt)).toBe(true);
    expect(post.status).toBe("scheduled");

    await mockRequest("PATCH", "/posts/42/variants/x", { body: "edited" });
    post = await mockRequest<PostDetail>("GET", "/posts/42");
    expect(post.approvals.every((a) => a.revokedAt)).toBe(true);
    expect(post.status).toBe("in_review");
    expect(post.publications.filter((p) => p.status === "pending")).toHaveLength(0);
  });

  it("refuses to retry an unknown publication without confirm", async () => {
    const q = await mockRequest<{ items: { id: number; status: string }[] }>("GET", "/queue");
    const unknown = q.items.find((p) => p.status === "unknown")!;
    await expect(mockRequest("POST", `/publications/${unknown.id}/retry`, {})).rejects.toThrow(/Confirm/);
    await expect(mockRequest("POST", `/publications/${unknown.id}/retry`, { confirm: true })).resolves.toEqual({ ok: true });
  });
});

describe("demo API matches the server shapes", () => {
  beforeEach(() => resetMock());

  it("reports health like the server: queue object, bot state, paused", async () => {
    const d = await mockRequest<Dashboard>("GET", "/dashboard");
    expect(typeof d.health.queue).toBe("object");
    expect(["running", "off", "error"]).toContain(d.health.queue.state);
    expect(["off", "starting", "running", "error"]).toContain(d.health.bot);
    expect(typeof d.health.paused).toBe("boolean");
    for (const p of d.today.inReview) expect(Array.isArray(p.platforms)).toBe(true);
  });

  it("moves a scheduled publication and marks an unknown one as live", async () => {
    const q = await mockRequest<{ items: PubSummary[] }>("GET", "/queue");
    const pending = q.items.find((p) => p.status === "pending")!;
    const at = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const r = await mockRequest<{ ok: boolean; runAt: string }>("POST", `/publications/${pending.id}/reschedule`, { at });
    expect(r.runAt).toBe(at);
    await expect(mockRequest("POST", `/publications/${pending.id}/reschedule`, { at: "2020-01-01T00:00:00Z" })).rejects.toThrow(/passed/);
    const unknown = q.items.find((p) => p.status === "unknown")!;
    await mockRequest("POST", `/publications/${unknown.id}/mark-published`, { url: "https://example.com/p/1" });
    const after = await mockRequest<{ items: PubSummary[] }>("GET", "/queue");
    expect(after.items.find((p) => p.id === unknown.id)).toMatchObject({ status: "published", url: "https://example.com/p/1" });
  });

  it("tests accounts and reports usage totals as an object", async () => {
    await expect(mockRequest("POST", "/accounts/anthropic/test")).resolves.toMatchObject({ ok: true });
    await expect(mockRequest("POST", "/accounts/instagram/test")).resolves.toMatchObject({ ok: false });
    const u = await mockRequest<Usage>("GET", "/usage?days=7");
    expect(u.total.costUsd).toBeGreaterThan(0);
    expect(u.byDay[0]).toHaveProperty("day");
  });

  it("slugifies a slug sent in a post patch", async () => {
    const p = await mockRequest<Post>("PATCH", "/posts/42", { slug: "My New Slug!" });
    expect(p.slug).toBe("my-new-slug");
  });
});
