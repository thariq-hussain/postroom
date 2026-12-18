import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setConfigForTests } from "../config.js";
import { checkStorage, isStorageError, storageMessage } from "./storage.js";

describe("storage", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  });

  it("knows which disk errors a retry can't fix", () => {
    expect(isStorageError(Object.assign(new Error("x"), { code: "EACCES" }))).toBe(true);
    expect(isStorageError(Object.assign(new Error("x"), { code: "ENOSPC" }))).toBe(true);
    expect(isStorageError(Object.assign(new Error("x"), { code: "ECONNRESET" }))).toBe(false);
    expect(isStorageError(new Error("plain"))).toBe(false);
    expect(isStorageError(null)).toBe(false);
  });

  it("explains a permission error in plain words", () => {
    const msg = storageMessage({ code: "EACCES", path: "/data/media/posts" });
    expect(msg).toContain("isn't allowed to write");
    expect(msg).toContain("/data/media/posts");
  });

  it("passes when both folders are writable", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pr-storage-"));
    dirs.push(root);
    setConfigForTests({ MEDIA_DIR: path.join(root, "media"), BACKUP_DIR: path.join(root, "backups") });
    const r = await checkStorage();
    expect(r).toEqual({ ok: true, problems: [] });
  });
});
