import { beforeEach, describe, expect, it } from "vitest";
import { androidBrowserTab, pushHint, pushTurnedOff, syncPush } from "./pwa";

describe("syncPush", () => {
  beforeEach(() => localStorage.clear());
  it("does nothing where the browser can't show notifications", async () => {
    expect(await syncPush()).toBe("skipped");
  });
  it("remembers when notifications were turned off on purpose", () => {
    expect(pushTurnedOff()).toBe(false);
    localStorage.setItem("postroom-push-off", "1");
    expect(pushTurnedOff()).toBe(true);
  });
});

describe("pushHint", () => {
  const app = { app: true, standalone: true, android: true as boolean | null };
  it("says nothing outside the Android app or when notifications are on", () => {
    expect(pushHint("off", { ...app, app: false })).toBeNull();
    expect(pushHint("on", { ...app, android: false })).toBeNull();
  });
  it("points to Android settings when Android has them off", () => {
    expect(pushHint("off", { ...app, android: false })).toMatch(/Android Settings > Apps > Postroom/);
  });
  it("explains Chrome holding them back when the app opened like a web page", () => {
    expect(pushHint("denied", { ...app, standalone: false })).toMatch(/treating it like a web page/);
  });
  it("says how to clear Chrome's block when Android allows them but the page is blocked", () => {
    const hint = pushHint("denied", { ...app, host: "post.example.com" });
    expect(hint).toMatch(/^Android allows Postroom's notifications, but Chrome still has them blocked/);
    expect(hint).toMatch(/can't undo that/);
    expect(hint).toMatch(/Site settings > Notifications, tap post\.example\.com under Blocked and choose Allow/);
    expect(hint).not.toMatch(/ask again/);
    expect(pushHint("denied", { ...app, android: null, host: "h" })).toMatch(/^Chrome has notifications blocked/);
    expect(pushHint("off", app)).toBeNull();
  });
});

describe("androidBrowserTab", () => {
  it("counts a Chrome tab on Android, even an installed copy, but not the Postroom app", () => {
    expect(androidBrowserTab({ android: true, app: false, standalone: false })).toBe(true);
    expect(androidBrowserTab({ android: true, app: false, standalone: true })).toBe(true);
    expect(androidBrowserTab({ android: true, app: true, standalone: true })).toBe(false);
    expect(androidBrowserTab({ android: false, app: false, standalone: false })).toBe(false);
  });
});
