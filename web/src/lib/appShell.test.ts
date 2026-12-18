import { beforeEach, describe, expect, it } from "vitest";
import { androidNotifyAllowed, checkShellUpdate, inAndroidApp, installedShell, noteShellFromUrl, pickUpdate, skipShell } from "./appShell";

describe("Android app shell updates", () => {
  beforeEach(() => localStorage.clear());

  it("offers only a newer shell that was not skipped", () => {
    expect(pickUpdate({ versionCode: 102, versionName: "2.2" }, 0, 0)).toEqual({ versionCode: 102, versionName: "2.2" });
    expect(pickUpdate({ versionCode: 102 }, 102, 0)).toBeNull();
    expect(pickUpdate({ versionCode: 102 }, 0, 102)).toBeNull();
    expect(pickUpdate({ nope: true }, 0, 0)).toBeNull();
    expect(pickUpdate(null, 0, 0)).toBeNull();
  });

  it("remembers the app and its shell from the start address", () => {
    noteShellFromUrl("?source=pwa");
    expect(inAndroidApp()).toBe(false);
    noteShellFromUrl("?source=twa");
    expect(inAndroidApp()).toBe(true);
    expect(installedShell()).toBe(0);
    noteShellFromUrl("?source=twa&shell=102");
    expect(installedShell()).toBe(102);
    noteShellFromUrl("?shell=abc");
    expect(installedShell()).toBe(102);
  });

  it("remembers whether Android allows the app's notifications", () => {
    expect(androidNotifyAllowed()).toBeNull();
    noteShellFromUrl("?source=twa&shell=104&notif=off");
    expect(androidNotifyAllowed()).toBe(false);
    noteShellFromUrl("?source=twa&shell=104&notif=on");
    expect(androidNotifyAllowed()).toBe(true);
    noteShellFromUrl("?notif=maybe");
    expect(androidNotifyAllowed()).toBe(true);
  });

  it("checks the server only inside the app", async () => {
    const fake = (async () => new Response(JSON.stringify({ versionCode: 102, versionName: "2.2" }))) as typeof fetch;
    expect(await checkShellUpdate(fake)).toBeNull();
    noteShellFromUrl("?source=twa");
    expect(await checkShellUpdate(fake)).toEqual({ versionCode: 102, versionName: "2.2" });
    skipShell(102);
    expect(await checkShellUpdate(fake)).toBeNull();
    const missing = (async () => new Response("", { status: 404 })) as typeof fetch;
    localStorage.clear();
    noteShellFromUrl("?source=twa");
    expect(await checkShellUpdate(missing)).toBeNull();
  });
});
