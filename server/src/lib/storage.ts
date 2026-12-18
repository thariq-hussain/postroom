import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../config.js";

const STORAGE_CODES = new Set(["EACCES", "EPERM", "EROFS", "ENOSPC", "EDQUOT"]);

/**
 * True for disk errors that a retry can't fix (no permission, read-only, full disk). A job that hits
 * one should mark its post failed with the reason instead of retrying, so nothing sits in "drafting".
 */
export function isStorageError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && STORAGE_CODES.has(code);
}

/** Plain words for a storage error, for the post's error line and the event log. */
export function storageMessage(err: unknown): string {
  const e = err as { code?: string; path?: string; message?: string };
  const where = e.path ? ` (${e.path})` : "";
  switch (e.code) {
    case "EACCES":
    case "EPERM":
      return `Postroom isn't allowed to write to its data folder${where}. Restart the container so it can fix the folder's owner, or give the folder to uid 1000.`;
    case "EROFS":
      return `Postroom's data folder is read-only${where}.`;
    case "ENOSPC":
    case "EDQUOT":
      return `The disk holding Postroom's data folder is full${where}.`;
    default:
      return e.message ?? String(err);
  }
}

export type StorageCheck = { ok: boolean; problems: string[] };

let last: StorageCheck | null = null;

/** Try writing a small file in the media and backup folders. */
export async function checkStorage(): Promise<StorageCheck> {
  const cfg = loadConfig();
  const problems: string[] = [];
  for (const dir of [cfg.MEDIA_DIR, cfg.BACKUP_DIR]) {
    const probe = path.join(path.resolve(dir), `.write-check-${process.pid}`);
    try {
      await mkdir(path.dirname(probe), { recursive: true });
      await writeFile(probe, "ok");
      await unlink(probe);
    } catch (err) {
      problems.push(storageMessage(Object.assign(err as object, { path: path.resolve(dir) })));
    }
  }
  last = { ok: problems.length === 0, problems };
  return last;
}

/** The result of the last check, or a fresh one if none has run. */
export async function storageStatus(): Promise<StorageCheck> {
  return last ?? checkStorage();
}
