import type { MediaInput } from "../../providers/types.js";
import { USER_AGENT } from "../ingest/http.js";
import type { FetchFn } from "../ingest/types.js";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** About two minutes of phone video; longer clips are looked at through their cover picture instead. */
export const MAX_VIDEO_BYTES = 80 * 1024 * 1024;

/**
 * Download one picture or video into memory, stopping as soon as it passes the size cap.
 * Returns null on any error, a wrong content type or a file that is too big.
 */
export async function downloadMedia(fetchFn: FetchFn, url: string, kind: "image" | "video", userAgent = USER_AGENT): Promise<MediaInput | null> {
  const max = kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  try {
    const res = await fetchFn(url, {
      headers: { "User-Agent": userAgent, Accept: kind === "image" ? "image/*" : "video/*,*/*;q=0.5" },
      redirect: "follow",
      signal: AbortSignal.timeout(kind === "image" ? 30_000 : 120_000),
    });
    if (!res.ok || !res.body) return null;
    let mime = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") mime = kind === "video" ? "video/mp4" : "image/jpeg";
    if (kind === "image" && !mime.startsWith("image/")) return null;
    if (kind === "video" && !mime.startsWith("video/")) return null;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > max) {
      await res.body.cancel().catch(() => undefined);
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    if (size === 0) return null;
    return { mime, data: Buffer.concat(chunks) };
  } catch {
    return null;
  }
}
