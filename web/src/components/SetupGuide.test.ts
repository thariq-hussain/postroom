import { describe, expect, it } from "vitest";
import { accountTested, guideSteps, type GuideState } from "./SetupGuide";
import type { PublicAccount, PubSummary } from "../api/types";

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

const base: GuideState = {
  accounts: [],
  tests: {},
  health: { queue: { state: "off" }, bot: "off", dryRun: true, killSwitch: false, paused: false },
  live: { blog: false },
  queue: [],
  today: undefined,
};

describe("setup guide steps", () => {
  it("starts with only sign in done on an empty install", () => {
    expect(guideSteps(base)).toEqual({ signin: true, connect: false, test: false, testmode: true, testday: false });
  });

  it("needs Anthropic and one publishing account to call accounts connected", () => {
    expect(guideSteps({ ...base, accounts: [acc("anthropic")] }).connect).toBe(false);
    expect(guideSteps({ ...base, accounts: [acc("anthropic"), acc("linkedin")] }).connect).toBe(true);
  });

  it("counts a test from this browser or a server check, and a failed test wins", () => {
    expect(accountTested(acc("x", { connected: false }), {})).toBeNull();
    expect(accountTested(acc("x"), {})).toBeNull();
    expect(accountTested(acc("x", { lastCheckedAt: "2026-12-15T08:00:00Z" }), {})).toBe(true);
    expect(accountTested(acc("x", { lastCheckedAt: "2026-12-15T08:00:00Z" }), { x: { ok: false, at: "", detail: "bad key" } })).toBe(false);
    const s = guideSteps({ ...base, accounts: [acc("anthropic"), acc("x")], tests: { anthropic: { ok: true, at: "", detail: "" }, x: { ok: true, at: "", detail: "" } } });
    expect(s.test).toBe(true);
  });

  it("flags real posting unless the server forces a dry run", () => {
    expect(guideSteps({ ...base, health: { ...base.health!, dryRun: false }, live: { linkedin: true } }).testmode).toBe(false);
    expect(guideSteps({ ...base, health: { ...base.health!, dryRun: true }, live: { linkedin: true } }).testmode).toBe(true);
  });

  it("finishes the test day when a dry run publication went out", () => {
    const pub = { id: 1, postId: 1, variantId: 1, postTitle: "t", platform: "linkedin", status: "published", dryRun: true } as PubSummary;
    expect(guideSteps({ ...base, queue: [pub] }).testday).toBe(true);
    expect(guideSteps({ ...base, queue: [{ ...pub, dryRun: false }] }).testday).toBe(false);
  });
});
