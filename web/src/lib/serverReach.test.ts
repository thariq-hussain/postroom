import { describe, expect, it } from "vitest";
import { reconnectUrl, safePath, serverAnswers } from "./serverReach";

describe("server reach", () => {
  it("keeps only paths inside Postroom", () => {
    expect(safePath("/queue?x=1")).toBe("/queue?x=1");
    expect(safePath("//evil.example")).toBe("/");
    expect(safePath("https://evil.example")).toBe("/");
    expect(safePath("/a b")).toBe("/");
  });

  it("builds the app's connect link", () => {
    expect(reconnectUrl("/review")).toBe("intent://connect?path=%2Freview#Intent;scheme=postroom;package=com.example.postroom;end");
  });

  it("treats a failed or non-200 health check as unreachable", async () => {
    expect(await serverAnswers((async () => new Response("{}", { status: 200 })) as typeof fetch)).toBe(true);
    expect(await serverAnswers((async () => new Response("", { status: 502 })) as typeof fetch)).toBe(false);
    expect(await serverAnswers((async () => { throw new TypeError("offline"); }) as typeof fetch)).toBe(false);
  });
});
