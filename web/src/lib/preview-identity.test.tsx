import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { mockRequest } from "../api/mock";
import type { PostDetail, PublicAccount } from "../api/types";
import { buildPreviewItems } from "../components/motion/HPlatformPreviews";
import { accountIdentity, previewIdentity } from "./preview-identity";

const acc = (kind: PublicAccount["kind"], extra: Partial<PublicAccount> = {}): PublicAccount => ({
  kind,
  displayName: "",
  connected: true,
  meta: {},
  expiresAt: null,
  status: "ok",
  lastCheckedAt: null,
  lastError: null,
  ...extra,
});

describe("preview identity", () => {
  it("takes the name, handle and saved picture from the signed-in account", () => {
    expect(accountIdentity(acc("x", { displayName: "@by_alex", meta: { username: "by_alex", profileName: "Alex Rivera", avatar: "avatars/x.jpg", profileAt: "2026-12-16T14:00:00Z" } }))).toEqual({
      connected: true,
      name: "Alex Rivera",
      handle: "by_alex",
      avatar: "/media/avatars/x.jpg?v=2026-12-16T14%3A00%3A00Z",
    });
    // Before the profile is fetched, the handle still comes from the sign-in.
    expect(accountIdentity(acc("threads", { displayName: "@alex.builds" }))).toMatchObject({ handle: "alex.builds", name: "", avatar: undefined });
    expect(accountIdentity(acc("linkedin", { displayName: "Alex Rivera" }))).toMatchObject({ name: "Alex Rivera", handle: "" });
    expect(accountIdentity(acc("instagram", { meta: { avatar: "../secret.png" } })).avatar).toBeUndefined();
    expect(accountIdentity(acc("x", { connected: false }))).toEqual({ connected: false, name: "", handle: "" });
  });

  it("draws each preview as its account and marks a platform that isn't connected", async () => {
    const post = await mockRequest<PostDetail>("GET", "/posts/42");
    const accounts = [
      acc("x", { displayName: "@by_alex", meta: { username: "by_alex", profileName: "Alex X", avatar: "avatars/x.png" } }),
      acc("linkedin", { connected: false }),
    ];
    const items = buildPreviewItems(post, previewIdentity(undefined, accounts));
    const x = items.find((i) => i.id === "x");
    const li = items.find((i) => i.id === "linkedin");
    expect(li!.note).toBe("Not connected");
    expect(x!.note).toBeUndefined();
    const { container } = render(<>{x!.content}</>);
    expect(screen.getAllByText("Alex X").length).toBeGreaterThan(0);
    expect(container.textContent).toContain("@by_alex");
    expect(container.querySelector('img[src="/media/avatars/x.png"]')).not.toBeNull();
  });

  it("says nothing about connections while the accounts are still loading", async () => {
    const post = await mockRequest<PostDetail>("GET", "/posts/42");
    const items = buildPreviewItems(post, previewIdentity(undefined, undefined));
    expect(items.some((i) => i.note === "Not connected")).toBe(false);
  });
});
