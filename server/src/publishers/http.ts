import { redact } from "../lib/logger.js";
import { PublishError } from "./types.js";
import { noteStep } from "../pipeline/pub-progress.js";

/** Indirection so tests can make waits instant. */
export const timing = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    public readonly url: string,
  ) {
    super(`HTTP ${status} from ${url}: ${summarize(body)}`);
    this.name = "HttpError";
  }
}

/** Timeout, connection reset or a body that could not be read: the outcome is not known. */
export class NetworkError extends Error {
  constructor(message: string, public readonly url: string) {
    super(`${message} (${url})`);
    this.name = "NetworkError";
  }
}

export type HttpResponse = { status: number; headers: Headers; json: unknown; text: string };

export type HttpInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | FormData | Uint8Array | URLSearchParams;
  timeoutMs?: number;
};

/** URL without query string, for messages and logs. */
export function safeUrl(url: string): string {
  const i = url.indexOf("?");
  return i === -1 ? url : `${url.slice(0, i)}?…`;
}

function summarize(body: unknown): string {
  const s = typeof body === "string" ? body : JSON.stringify(body ?? "");
  return s.length > 300 ? `${s.slice(0, 300)}...` : s;
}

/** fetch with a timeout. Non-2xx throws HttpError (body redacted); network problems throw NetworkError. */
export async function http(url: string, init: HttpInit = {}): Promise<HttpResponse> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? "GET",
      headers: init.headers,
      body: init.body as BodyInit | undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
    });
  } catch (err) {
    throw new NetworkError(err instanceof Error ? err.message : String(err), safeUrl(url));
  }
  let text = "";
  try {
    text = await res.text();
  } catch (err) {
    throw new NetworkError(`response body lost: ${err instanceof Error ? err.message : String(err)}`, safeUrl(url));
  }
  let json: unknown = undefined;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  if (!res.ok) throw new HttpError(res.status, redact(json ?? text.slice(0, 500)), safeUrl(url));
  return { status: res.status, headers: res.headers, json, text };
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * A step before anything becomes public (uploads, containers, lookups).
 * Any error means nothing was published.
 */
export async function pre<T>(step: string, fn: () => Promise<T>): Promise<T> {
  await noteStep(step);
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PublishError) throw err;
    throw new PublishError(`${step} failed: ${errText(err)}`, "definite", err instanceof HttpError ? err.body : undefined);
  }
}

/**
 * The call that makes the post public. A 4xx answer (except 408) means the platform refused it.
 * Anything else (timeout, 5xx, lost body) may or may not have published.
 */
export async function commitStep<T>(step: string, fn: () => Promise<T>): Promise<T> {
  await noteStep(step);
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PublishError) throw err;
    if (err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 408) {
      throw new PublishError(`${step} was refused: ${errText(err)}`, "definite", err.body);
    }
    throw new PublishError(
      `${step} got no clear answer (${errText(err)}). It may or may not be live; check the platform before retrying.`,
      "ambiguous",
      err instanceof HttpError ? err.body : undefined,
    );
  }
}

/**
 * Poll a public URL until it answers 200 or the deadline passes. Always tries at least once.
 * HEAD first; falls back to GET when HEAD is not allowed.
 */
export async function waitForUrl(url: string, deadlineMs: number, intervalMs = 30_000): Promise<boolean> {
  for (;;) {
    try {
      const res = await fetch(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(15_000) });
      if (res.status === 200) return true;
      if (res.status === 405 || res.status === 403) {
        const g = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(15_000) });
        if (g.status === 200) return true;
      }
    } catch {
      // not live yet
    }
    if (timing.now() + intervalMs > deadlineMs) return false;
    await timing.sleep(intervalMs);
  }
}

/** Poll a status function until it returns "done"; throws PublishError on "error" or when attempts run out. */
export async function pollUntil(
  step: string,
  check: () => Promise<{ state: "done" | "wait" | "error"; detail?: string }>,
  opts: { attempts: number; intervalMs: number },
): Promise<void> {
  for (let i = 0; i < opts.attempts; i++) {
    const r = await check();
    if (r.state === "done") return;
    if (r.state === "error") throw new PublishError(`${step}: ${r.detail ?? "processing failed"}`, "definite");
    await timing.sleep(opts.intervalMs);
  }
  throw new PublishError(`${step}: still not ready after ${opts.attempts} checks`, "definite");
}
