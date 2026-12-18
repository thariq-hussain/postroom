import { describe, expect, it } from "vitest";
import { linkedinCanComment, linkedinTexts } from "./linkedin.js";
import { xPosts } from "./x.js";
import type { VariantRow } from "./types.js";

const v = (body: string, extras: Record<string, unknown>) => ({ body, extras }) as unknown as VariantRow;
const link = "https://example.com/a";

describe("LinkedIn link placement", () => {
  it("knows comment access only from the granted scopes", () => {
    expect(linkedinCanComment(undefined)).toBe(false);
    expect(linkedinCanComment({})).toBe(false);
    expect(linkedinCanComment({ grantedScopes: "openid,profile,w_member_social" })).toBe(false);
    expect(linkedinCanComment({ grantedScopes: "openid profile w_member_social w_member_social_feed" })).toBe(true);
  });

  it("keeps the link in the first comment when comments are allowed", () => {
    const r = linkedinTexts({ variant: v("Post text", { firstComment: `Full write-up: ${link}` }), link }, true);
    expect(r).toEqual({ body: "Post text", comment: `Full write-up: ${link}` });
  });

  it("moves the comment, with the link, to the end of the post when comments are refused", () => {
    const r = linkedinTexts({ variant: v("Post text", { firstComment: `Full write-up: ${link}` }), link }, false);
    expect(r).toEqual({ body: `Post text\n\nFull write-up: ${link}`, comment: "" });
  });

  it("still adds the link when there is no first comment text", () => {
    expect(linkedinTexts({ variant: v("Post text", {}), link }, false)).toEqual({ body: `Post text\n\n${link}`, comment: "" });
  });
});

describe("X opening post", () => {
  it("is not posted twice when the thread repeats it with different spacing", () => {
    expect(xPosts({ variant: v("one  two", { thread: ["one two", "three"] }), link: null })).toEqual(["one two", "three"]);
  });
});
